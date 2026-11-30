import { describe, expect, it } from "vitest";

const { resolvePlaywrightProxy, GeminiProxyConfigError } = await import(
  "../../open-sse/executors/gemini-web.js"
);

describe("resolvePlaywrightProxy", () => {
  it("returns null without a configured proxy", () => {
    expect(resolvePlaywrightProxy(null)).toBe(null);
    expect(resolvePlaywrightProxy({})).toBe(null);
    expect(resolvePlaywrightProxy({ connectionProxyEnabled: false, connectionProxyUrl: "http://p:3128" })).toBe(null);
    expect(resolvePlaywrightProxy({ connectionProxyEnabled: true, connectionProxyUrl: "  " })).toBe(null);
  });

  it("passes a plain http proxy through", () => {
    expect(
      resolvePlaywrightProxy({ connectionProxyEnabled: true, connectionProxyUrl: "http://127.0.0.1:7890/" })
    ).toEqual({ server: "http://127.0.0.1:7890" });
  });

  it("defaults a schemeless host:port to http", () => {
    expect(
      resolvePlaywrightProxy({ connectionProxyEnabled: true, connectionProxyUrl: "127.0.0.1:7890" })
    ).toEqual({ server: "http://127.0.0.1:7890" });
  });

  it("keeps socks5", () => {
    expect(
      resolvePlaywrightProxy({ connectionProxyEnabled: true, connectionProxyUrl: "socks5://10.0.0.2:1080" })
    ).toEqual({ server: "socks5://10.0.0.2:1080" });
  });

  it("splits inline credentials out of the URL", () => {
    expect(
      resolvePlaywrightProxy({ connectionProxyEnabled: true, connectionProxyUrl: "http://us%40r:pa%3Ass@proxy.local:8080" })
    ).toEqual({ server: "http://proxy.local:8080", username: "us@r", password: "pa:ss" });
  });

  it("goes direct when no_proxy excludes gemini", () => {
    expect(
      resolvePlaywrightProxy({
        connectionProxyEnabled: true,
        connectionProxyUrl: "http://127.0.0.1:7890",
        connectionNoProxy: "localhost,.google.com",
      })
    ).toBe(null);
  });

  describe("misconfiguration is a 400, not a retry", () => {
    const shape = (opts) => {
      try {
        resolvePlaywrightProxy(opts);
      } catch (error) {
        return error;
      }
      return null;
    };

    it("rejects a relay backend", () => {
      const error = shape({ vercelRelayUrl: "https://relay.example.com" });
      expect(error).toBeInstanceOf(GeminiProxyConfigError);
      expect(error.message).toMatch(/relay proxy/);
    });

    it("rejects strict proxy with no URL instead of using the direct IP", () => {
      const error = shape({ connectionProxyEnabled: true, strictProxy: true, connectionProxyUrl: "" });
      expect(error).toBeInstanceOf(GeminiProxyConfigError);
      expect(error.message).toMatch(/Strict proxy/);
    });

    it("rejects an unparseable proxy URL", () => {
      const error = shape({ connectionProxyEnabled: true, connectionProxyUrl: "http://[bad" });
      expect(error).toBeInstanceOf(GeminiProxyConfigError);
      expect(error.message).toMatch(/Invalid proxy URL/);
    });
  });
});
