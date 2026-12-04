# @9router/code-mode-client

Client-side Code Mode runtime for the 9Router MCP hub (M2). The client fetches the profile's Code Mode API surface from the hub and runs snippets in a local `node:vm` sandbox, proxying `mcp.<ns>.<fn>(args)` calls back to the hub gateway via Streamable HTTP.

This keeps LLM-generated code on the harness side (Cloudflare "Code Mode" model) while 9Router still owns upstream connection/auth/redaction.

## Install (workspace)

```json
{
  "dependencies": { "@9router/code-mode-client": "workspace:*" }
}
```

## Use

```js
import { CodeModeClient } from "@9router/code-mode-client";

const client = new CodeModeClient({
  baseUrl: "http://127.0.0.1:20128",
  profile: "default",
  // nsSpec maps mcp.<ns>.<fn> -> exposed upstream tool name on the hub
  nsSpec: {
    memory: { search_memory: "memory__search_memory" },
  },
  limits: { timeoutMs: 30000, maxCalls: 32, maxOutputChars: 50000 },
});

await client.initialize();
const res = await client.run(`
  const r = await mcp.memory.search_memory({ query: "git workflow", limit: 2 });
  return text(r);
`);
console.log(res);
```

## Notes

- `node:vm` is not a security boundary. Use isolated-vm / a Worker / a container if the snippet is untrusted in a hostile multi-tenant context.
- The client does not persist secrets; headers you pass are used only for the hub transport.
- The hub still enforces its own sandbox/auth/redaction when you call `9router__run_code` server-side (M1). M2 runs code on your side and calls upstream tools through the hub as normal `tools/call`.
