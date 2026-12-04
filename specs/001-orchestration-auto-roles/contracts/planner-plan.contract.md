# Planner plan contract (internal)

Internal contract between the planner model's output and `open-sse/services/combo.js:1492` `parsePlan`.
This is **not** an HTTP wire format; it is the JSON object the planner must return inside its response
text (the current code already accepts the object wrapped in prose or a fenced block — see
`combo.js:1492-1504`).

## Object shape

```json
{
  "subtasks": [
    {
      "title": "string, short",
      "need": "coding|reasoning|agent|chat|null",
      "worker": "provider/model-id already listed in the combo's worker roster",
      "instruction": "string, the only thing the worker receives"
    }
  ]
}
```

### `need` (NEW, optional)

- Type: one of the closed vocabulary `ROLE_VOCAB` (`"coding"`, `"reasoning"`, `"agent"`, `"chat"`) or
  `null` / omitted.
- Meaning: the capability the subtask requires. The engine uses it to select a worker by ranking
  (contract in `contracts/assignment.contract.md`). The planner may omit it: the plan still runs, with
  assignment falling back to the planner's `worker` pick then to round-robin.
- Lenient: any other string, a number, or a misspelling is treated as `null` (no requirement). The
  parser must not throw and must not reject the plan for an unknown `need`.

### `worker` (existing)

- The planner may still name a worker; when it does, the assignment step may *overrule* it if a ranked
  model is a materially better fit (recorded as `resolution = "overruled"` in the assignment record).
- An unknown `worker` (not present in the `workers` array) is still coerced to
  `workers[i % workers.length]`, exactly as today (`combo.js:1500`).

### Limits

- `max` is enforced by `parsePlan(text, max, workers)`: a longer array is truncated to `max`. Level
  scaling (`combo.js:1628-1629`: L1–L2 → 1, L3 → `cfg.maxSubtasks`, L4 → `2× cfg.maxSubtasks`) computes
  `max` before the planner call, so the planner receives that value in the prompt.
- `subtasks` that are not objects, or that lack a string `instruction`, are dropped.

## Planner prompt changes

`buildPlannerPrompt(max, workers, profiles)` (`combo.js:1476`) gains one sentence:
> "For each subtask set `need` to one of `coding|reasoning|agent|chat` when the task clearly requires it,
> otherwise `null`. The engine may override your `worker` choice if a better-ranked model fits."

Profiles continue to be the source of human-readable rank hints; they are not replaced by `need`.

## Validation rules (parsePlan)

| Input | Result |
|---|---|
| Not JSON, no fenced block | `[]` → handled upstream (planner answers directly) |
| `subtasks` missing or not an array | `[]` |
| Unknown `need` | set `need = null` |
| Unknown `worker` | overwrite with `workers[i % workers.length]` |
| Valid row | kept, with a resolved `worker` assigned by the assignment step downstream |

The downstream assignment step is a separate concern documented in `assignment.contract.md`. `parsePlan`
becomes responsible only for: parse, sanitize, cap — and for passing through the sanitized `need` field. 
