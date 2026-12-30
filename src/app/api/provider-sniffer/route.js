import { NextResponse } from "next/server";
import {
  READ_SNIFFER_PROVIDERS,
  WRITE_SNIFFER_PROVIDERS,
  READ_SNIFFER_SETTINGS,
  WRITE_SNIFFER_SETTINGS,
  mergeSnifferSettings,
  seedInitialCandidatesIfEmpty,
  verifyCandidate,
  checkFreeUsable,
  passesFreeGate,
  isAlreadyInRegistry,
  generateRegistryDraft,
  scanFreeLlmCatalog,
  installToRegistry,
  fetchProviderLogo,
  crawlProviderLogos,
} from "@/lib/providerSniffer.js";

export const dynamic = "force-dynamic";

// GET /api/provider-sniffer → list providers, settings, stats
export async function GET() {
  try {
    let providers = await READ_SNIFFER_PROVIDERS();
    if (!providers || providers.length === 0) {
      providers = await seedInitialCandidatesIfEmpty();
    }
    const settings = await READ_SNIFFER_SETTINGS();

    const stats = {
      total: providers.length,
      candidate: providers.filter((p) => p.status === "candidate").length,
      verified: providers.filter((p) => p.status === "verified").length,
      registered: providers.filter((p) => p.status === "registered").length,
      ignored: providers.filter((p) => p.status === "ignored").length,
      failed: providers.filter((p) => p.status === "failed").length,
    };

    return NextResponse.json({ providers, settings, stats });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

// POST /api/provider-sniffer → action dispatcher (verify, status, add, generateDraft)
export async function POST(request) {
  try {
    const body = await request.json();
    const { action, id, providerData, status, apiKey } = body;

    let providers = await READ_SNIFFER_PROVIDERS();
    if (!providers || providers.length === 0) {
      providers = await seedInitialCandidatesIfEmpty();
    }

    if (action === "add") {
      if (!providerData || !providerData.id || !providerData.baseUrl) {
        return NextResponse.json({ error: "id and baseUrl are required" }, { status: 400 });
      }

      // Check dupes
      const dupeCheck = isAlreadyInRegistry(providerData.id, providerData.baseUrl);
      const newEntry = {
        ...providerData,
        status: dupeCheck.inRegistry ? "registered" : (providerData.status || "candidate"),
        discoveredFrom: providerData.discoveredFrom || "Manual User Entry",
        lastVerifiedAt: null,
      };

      // Upsert. addedAt is server-authoritative: a brand-new entry gets now;
      // an existing entry keeps its original date even if the client sends one.
      const idx = providers.findIndex((p) => p.id === newEntry.id);
      if (idx >= 0) {
        const prevAddedAt = providers[idx].addedAt ?? null;
        providers[idx] = { ...providers[idx], ...newEntry, addedAt: prevAddedAt };
      } else {
        newEntry.addedAt = new Date().toISOString();
        providers.unshift(newEntry);
      }

      await WRITE_SNIFFER_PROVIDERS(providers);
      return NextResponse.json({ ok: true, provider: newEntry, dupeCheck });
    }

    if (action === "verify") {
      const target = providers.find((p) => p.id === id);
      if (!target) {
        return NextResponse.json({ error: `Provider ${id} not found` }, { status: 404 });
      }

      const res = await verifyCandidate(target, apiKey);
      target.lastVerifiedAt = new Date().toISOString();
      if (res.ok) {
        target.status = target.status === "registered" ? "registered" : "verified";
        target.verificationError = null;
        target.verificationNote = res.note;
        target.latencyMs = res.latencyMs;
      } else {
        target.status = "failed";
        target.verificationError = res.error;
      }

      await WRITE_SNIFFER_PROVIDERS(providers);
      return NextResponse.json({ ok: true, result: res, provider: target });
    }

    if (action === "checkFree") {
      const target = providers.find((p) => p.id === id);
      if (!target) {
        return NextResponse.json({ error: `Provider ${id} not found` }, { status: 404 });
      }

      const settings = await READ_SNIFFER_SETTINGS();
      const evidence = typeof body.evidence === "string" && body.evidence.trim()
        ? body.evidence.trim()
        : undefined;
      const forceRefresh = Boolean(body.forceRefresh);
      const verdict = await checkFreeUsable(
        { ...target },
        {
          evidence,
          evidenceSource: body.evidenceSource,
          forceRefresh,
          evidenceMode: settings.evidenceMode,
          evidenceTtlHours: settings.evidenceTtlHours,
          evidenceMaxSources: settings.evidenceMaxSources,
          evidenceMaxChars: settings.evidenceMaxChars,
          evidenceDiscovery: settings.evidenceDiscovery,
        },
      );
      target.freeCheck = verdict;
      if (verdict.freeUsable === "no") target.status = "ignored";
      await WRITE_SNIFFER_PROVIDERS(providers);
      return NextResponse.json({ ok: true, verdict, provider: target });
    }

    if (action === "checkFreeAll") {
      const settings = await READ_SNIFFER_SETTINGS();
      const forceRefresh = Boolean(body.forceRefresh);
      const results = { checked: 0, skipped: 0, yes: 0, no: 0, unknown: 0 };
      const pending = [];
      for (const p of providers) {
        // Skip providers already confirmed free-usable.
        if (p.freeCheck?.freeUsable === "yes") {
          results.skipped++;
          continue;
        }
        pending.push(p);
      }

      const BATCH_CONCURRENCY = 3;
      let cursor = 0;
      const runWorker = async () => {
        while (cursor < pending.length) {
          const p = pending[cursor++];
          try {
            const verdict = await checkFreeUsable(
              { ...p },
              {
                forceRefresh,
                evidenceMode: settings.evidenceMode,
                evidenceTtlHours: settings.evidenceTtlHours,
                evidenceMaxSources: settings.evidenceMaxSources,
                evidenceMaxChars: settings.evidenceMaxChars,
                evidenceDiscovery: settings.evidenceDiscovery,
              },
            );
            p.freeCheck = verdict;
            results.checked++;
            if (verdict.freeUsable === "yes") results.yes++;
            else if (verdict.freeUsable === "no") {
              results.no++;
              p.status = "ignored";
            } else {
              results.unknown++;
            }
          } catch (err) {
            p.freeCheck = {
              freeUsable: "unknown",
              confidence: null,
              source: "error",
              evidence: null,
              error: String(err?.message || err).slice(0, 300),
              checkedAt: new Date().toISOString(),
            };
            results.checked++;
            results.unknown++;
          }
          // Persist after each completed provider so interrupted runs keep progress.
          await WRITE_SNIFFER_PROVIDERS(providers);
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(BATCH_CONCURRENCY, pending.length) }, () => runWorker()),
      );
      return NextResponse.json({ ok: true, results });
    }

    if (action === "updateSettings") {
      const current = await READ_SNIFFER_SETTINGS();
      const allowed = [
        "evidenceMode",
        "evidenceTtlHours",
        "evidenceMaxSources",
        "evidenceMaxChars",
        "evidenceDiscovery",
        "evidenceSearchDiscovery",
      ];
      const patch = {};
      for (const key of allowed) {
        if (Object.prototype.hasOwnProperty.call(body.settings || body, key)) {
          patch[key] = (body.settings || body)[key];
        }
      }
      const next = mergeSnifferSettings({ ...current, ...patch, lastScanAt: current.lastScanAt });
      await WRITE_SNIFFER_SETTINGS(next);
      return NextResponse.json({ ok: true, settings: next });
    }

    // Manual, evidence-backed free-tier audit. Records who checked, what was
    // found and (for a clear "no") flips the provider to ignored. `freeTier` is the
    // finer verdict (free | ignore | unknown); `freeUsable` keeps the judge-shaped
    // contract. source stays "audit:manual" so a re-run of checkFreeAll never
    // mistakes an audit note for a judge verdict.
    if (action === "audit") {
      const target = providers.find((p) => p.id === id);
      if (!target) {
        return NextResponse.json({ error: `Provider ${id} not found` }, { status: 404 });
      }
      const freeTier = ["free", "ignore", "unknown"].includes(body.freeTier) ? body.freeTier : "unknown";
      let freeUsable = "unknown";
      if (freeTier === "free") freeUsable = "yes";
      else if (freeTier === "ignore") freeUsable = "no";
      target.freeCheck = {
        freeUsable,
        freeTier,
        confidence: freeTier === "unknown" ? null : 1,
        source: "audit:manual",
        judgeModel: null,
        evidence: String(body.evidence || "").slice(0, 1500),
        auditReason: String(body.reason || "").slice(0, 400),
        attempts: [],
        checkedAt: new Date().toISOString(),
      };
      if (freeTier === "ignore") target.status = "ignored";
      else if (freeTier === "free" && target.status === "ignored") target.status = "candidate";
      await WRITE_SNIFFER_PROVIDERS(providers);
      return NextResponse.json({ ok: true, provider: target });
    }

    if (action === "updateStatus") {
      const target = providers.find((p) => p.id === id);
      if (!target) {
        return NextResponse.json({ error: `Provider ${id} not found` }, { status: 404 });
      }

      target.status = status;
      await WRITE_SNIFFER_PROVIDERS(providers);
      return NextResponse.json({ ok: true, provider: target });
    }

    if (action === "generateDraft") {
      const target = providers.find((p) => p.id === id);
      if (!target) {
        return NextResponse.json({ error: `Provider ${id} not found` }, { status: 404 });
      }

      const draftCode = generateRegistryDraft(target);
      return NextResponse.json({ ok: true, draftCode, filename: `open-sse/providers/registry/${target.id}.js` });
    }

    if (action === "install") {
      const target = providers.find((p) => p.id === id);
      if (!target) {
        return NextResponse.json({ error: `Provider ${id} not found` }, { status: 404 });
      }

      if (!body.force && !passesFreeGate(target)) {
        return NextResponse.json({
          error: `Provider ${target.id} has not passed the free-without-billing check (Jev). Run \"Check free (Jev)\" first; use force: true to override.`,
        }, { status: 409 });
      }

      const dupeCheck = isAlreadyInRegistry(target.id, target.baseUrl);
      if (dupeCheck.inRegistry) {
        return NextResponse.json({
          error: `Provider ${target.id} is already in the 9router registry (${dupeCheck.registeredId}).`,
        }, { status: 409 });
      }

      const result = await installToRegistry(target);
      target.status = "registered";
      target.installedAt = new Date().toISOString();
      await WRITE_SNIFFER_PROVIDERS(providers);
      return NextResponse.json({ ok: true, ...result, provider: target });
    }

    if (action === "logo") {
      const target = providers.find((p) => p.id === id);
      if (!target) {
        return NextResponse.json({ error: `Provider ${id} not found` }, { status: 404 });
      }
      const result = await fetchProviderLogo(target);
      return NextResponse.json({ ok: result.ok, result });
    }

    if (action === "crawlLogos") {
      const result = await crawlProviderLogos(id ? providers.filter((p) => p.id === id) : providers);
      return NextResponse.json({ ok: true, ...result });
    }

    if (action === "scan") {
      const result = await scanFreeLlmCatalog();
      return NextResponse.json({ ok: true, ...result });
    }

    if (action === "delete") {
      providers = providers.filter((p) => p.id !== id);
      await WRITE_SNIFFER_PROVIDERS(providers);
      return NextResponse.json({ ok: true, providers });
    }

    return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
