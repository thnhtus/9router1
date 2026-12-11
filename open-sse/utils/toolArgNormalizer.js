/**
 * Schema-aware tool argument normalizer.
 *
 * Some upstream LLMs double-encode nested array or object parameters as JSON
 * strings inside tool-call arguments (e.g. `"edits": "[{\"oldText\":...}]"`).
 * Using the caller's declared `body.tools` JSON schemas, this module unwraps
 * stringified JSON values only when the target schema expects `array` or
 * `object` (and does not accept `string`), leaving legitimate string fields
 * (like `write.content` containing JSON) untouched.
 */

const MAX_SCHEMA_DEPTH = 16;
const MAX_TYPE_DEPTH = 6;

/**
 * Extract a map of toolName -> JSON schema from request `body.tools`.
 * Supports OpenAI Chat, OpenAI Responses, Claude, and Gemini tool shapes.
 */
export function extractToolSchemaMap(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return null;
  const map = new Map();

  for (const tool of tools) {
    if (!tool || typeof tool !== "object") continue;

    // OpenAI Chat: { type: "function", function: { name, parameters } }
    if (tool.function?.name && tool.function.parameters && typeof tool.function.parameters === "object") {
      map.set(tool.function.name, tool.function.parameters);
      continue;
    }

    // Claude: { name, input_schema }
    if (tool.name && tool.input_schema && typeof tool.input_schema === "object") {
      map.set(tool.name, tool.input_schema);
      continue;
    }

    // OpenAI Responses / generic: { name, parameters }
    if (tool.name && tool.parameters && typeof tool.parameters === "object") {
      map.set(tool.name, tool.parameters);
      continue;
    }

    // Gemini: { functionDeclarations: [{ name, parameters | parametersJsonSchema }] }
    if (Array.isArray(tool.functionDeclarations)) {
      for (const decl of tool.functionDeclarations) {
        const schema = decl?.parameters || decl?.parametersJsonSchema;
        if (decl?.name && schema && typeof schema === "object") {
          map.set(decl.name, schema);
        }
      }
    }
  }

  return map.size > 0 ? map : null;
}

function collectSchemaTypes(schema, depth = 0, out = new Set()) {
  if (!schema || typeof schema !== "object" || depth > MAX_TYPE_DEPTH) return out;

  if (typeof schema.type === "string") {
    out.add(schema.type);
  } else if (Array.isArray(schema.type)) {
    for (const t of schema.type) {
      if (typeof t === "string") out.add(t);
    }
  }

  if (!schema.type) {
    if (schema.properties && typeof schema.properties === "object") out.add("object");
    if (schema.items && typeof schema.items === "object") out.add("array");
  }

  for (const keyword of ["anyOf", "oneOf", "allOf"]) {
    if (Array.isArray(schema[keyword])) {
      for (const branch of schema[keyword]) {
        collectSchemaTypes(branch, depth + 1, out);
      }
    }
  }

  return out;
}

function resolveProperties(schema, depth = 0) {
  if (!schema || typeof schema !== "object" || depth > MAX_TYPE_DEPTH) return null;
  let merged = schema.properties && typeof schema.properties === "object"
    ? { ...schema.properties }
    : null;

  for (const keyword of ["anyOf", "oneOf", "allOf"]) {
    if (Array.isArray(schema[keyword])) {
      for (const branch of schema[keyword]) {
        const sub = resolveProperties(branch, depth + 1);
        if (sub) merged = merged ? { ...merged, ...sub } : sub;
      }
    }
  }
  return merged;
}

function resolveItemsSchema(schema, depth = 0) {
  if (!schema || typeof schema !== "object" || depth > MAX_TYPE_DEPTH) return null;
  if (schema.items && typeof schema.items === "object" && !Array.isArray(schema.items)) {
    return schema.items;
  }
  for (const keyword of ["anyOf", "oneOf", "allOf"]) {
    if (Array.isArray(schema[keyword])) {
      for (const branch of schema[keyword]) {
        const sub = resolveItemsSchema(branch, depth + 1);
        if (sub) return sub;
      }
    }
  }
  return null;
}

/**
 * Returns true if a tool's schema contains any array or object parameter
 * (excluding the root object itself), meaning streaming tool_calls for it
 * may need buffering to unwrap stringified nested JSON.
 */
export function schemaHasNestedStructuredParam(schema, depth = 0) {
  if (!schema || typeof schema !== "object" || depth > MAX_TYPE_DEPTH) return false;
  const props = resolveProperties(schema);
  if (!props) return false;

  for (const propSchema of Object.values(props)) {
    const types = collectSchemaTypes(propSchema);
    if ((types.has("array") || types.has("object")) && !types.has("string")) {
      return true;
    }
  }
  return false;
}

function unwrapBySchema(value, schema, depth = 0) {
  if (!schema || typeof schema !== "object" || depth > MAX_SCHEMA_DEPTH) return value;

  const types = collectSchemaTypes(schema);
  let current = value;

  if (typeof current === "string" && !types.has("string")) {
    const trimmed = current.trim();
    if (types.has("array") && trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) current = parsed;
      } catch {
        // Leave malformed JSON string untouched
      }
    } else if (types.has("object") && trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) current = parsed;
      } catch {
        // Leave malformed JSON string untouched
      }
    }
  }

  if (Array.isArray(current)) {
    const itemSchema = resolveItemsSchema(schema);
    if (!itemSchema) return current;
    return current.map((item) => unwrapBySchema(item, itemSchema, depth + 1));
  }

  if (current && typeof current === "object") {
    const props = resolveProperties(schema);
    if (!props) return current;
    const next = { ...current };
    for (const [key, val] of Object.entries(next)) {
      if (props[key]) {
        next[key] = unwrapBySchema(val, props[key], depth + 1);
      }
    }
    return next;
  }

  return current;
}

/**
 * Normalize tool call arguments (either a JSON string or an object) against
 * the declared tool schema. Returns the same type (string or object) as input.
 */
export function normalizeToolArguments(toolName, argsOrJson, toolSchemaMap) {
  if (!toolName || !toolSchemaMap?.size) return argsOrJson;
  const schema = toolSchemaMap.get(toolName);
  if (!schema) return argsOrJson;

  if (typeof argsOrJson === "string") {
    const trimmed = argsOrJson.trim();
    if (!trimmed) return argsOrJson;
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== "object") return argsOrJson;
      const normalized = unwrapBySchema(parsed, schema);
      return JSON.stringify(normalized);
    } catch {
      return argsOrJson;
    }
  }

  if (argsOrJson && typeof argsOrJson === "object") {
    return unwrapBySchema(argsOrJson, schema);
  }

  return argsOrJson;
}

/**
 * Normalize tool_calls / tool_use / function_call arguments in a complete
 * non-streaming response payload across OpenAI Chat, Claude, Responses, and Gemini.
 */
export function normalizeResponseToolCalls(payload, toolSchemaMap) {
  if (!payload || typeof payload !== "object" || !toolSchemaMap?.size) return payload;

  // OpenAI Chat Completions
  if (Array.isArray(payload.choices)) {
    for (const choice of payload.choices) {
      const toolCalls = choice?.message?.tool_calls;
      if (!Array.isArray(toolCalls)) continue;
      for (const tc of toolCalls) {
        if (tc?.function?.name && tc.function.arguments !== undefined) {
          tc.function.arguments = normalizeToolArguments(tc.function.name, tc.function.arguments, toolSchemaMap);
        }
      }
    }
  }

  // Claude Messages
  if (Array.isArray(payload.content)) {
    for (const block of payload.content) {
      if (block?.type === "tool_use" && block.name && block.input !== undefined) {
        block.input = normalizeToolArguments(block.name, block.input, toolSchemaMap);
      }
    }
  }

  // OpenAI Responses API
  if (Array.isArray(payload.output)) {
    for (const item of payload.output) {
      if (item?.type === "function_call" && item.name && item.arguments !== undefined) {
        item.arguments = normalizeToolArguments(item.name, item.arguments, toolSchemaMap);
      }
    }
  }

  // Gemini
  if (Array.isArray(payload.candidates)) {
    for (const candidate of payload.candidates) {
      const parts = candidate?.content?.parts;
      if (!Array.isArray(parts)) continue;
      for (const part of parts) {
        if (part?.functionCall?.name && part.functionCall.args !== undefined) {
          part.functionCall.args = normalizeToolArguments(part.functionCall.name, part.functionCall.args, toolSchemaMap);
        }
      }
    }
  }

  return payload;
}

/**
 * Create a per-stream normalizer for SSE chunks in passthrough mode.
 * Only buffers tool_call `arguments` when the tool's schema declares nested
 * array/object parameters; scalar-only tools (e.g. write, bash, read) pass
 * through with zero buffering.
 */
export function createStreamToolArgNormalizer(toolSchemaMap) {
  if (!toolSchemaMap?.size) return null;
  const toolNames = new Map();
  const argBuffers = new Map();

  const drainEntry = (idx) => {
    const raw = argBuffers.get(idx);
    argBuffers.delete(idx);
    if (!raw) return null;
    const name = toolNames.get(idx);
    return name ? normalizeToolArguments(name, raw, toolSchemaMap) : raw;
  };

  return {
    normalizeChunk(parsed) {
      if (!parsed || typeof parsed !== "object") return false;
      let mutated = false;

      if (Array.isArray(parsed.choices)) {
        for (const choice of parsed.choices) {
          if (Array.isArray(choice?.message?.tool_calls)) {
            for (const tc of choice.message.tool_calls) {
              if (tc?.function?.name && tc.function.arguments !== undefined) {
                const norm = normalizeToolArguments(tc.function.name, tc.function.arguments, toolSchemaMap);
                if (norm !== tc.function.arguments) {
                  tc.function.arguments = norm;
                  mutated = true;
                }
              }
            }
          }

          if (Array.isArray(choice?.delta?.tool_calls)) {
            for (const tc of choice.delta.tool_calls) {
              const idx = tc.index ?? 0;
              if (tc.function?.name) toolNames.set(idx, tc.function.name);
              const toolName = tc.function?.name || toolNames.get(idx);
              const schema = toolName ? toolSchemaMap.get(toolName) : null;
              if (!schema || !schemaHasNestedStructuredParam(schema)) continue;

              if (typeof tc.function?.arguments === "string" && tc.function.arguments.length > 0) {
                const next = (argBuffers.get(idx) || "") + tc.function.arguments;
                argBuffers.set(idx, next);
                try {
                  const parsedArgs = JSON.parse(next);
                  if (parsedArgs && typeof parsedArgs === "object") {
                    tc.function.arguments = normalizeToolArguments(toolName, next, toolSchemaMap);
                    argBuffers.delete(idx);
                    mutated = true;
                    continue;
                  }
                } catch {
                  // Incomplete JSON fragment; hold until complete
                }
                tc.function.arguments = "";
                mutated = true;
              }
            }
          }

          if (choice?.finish_reason && argBuffers.size > 0) {
            const flushedCalls = [];
            for (const idx of [...argBuffers.keys()]) {
              const args = drainEntry(idx);
              if (args) flushedCalls.push({ index: idx, function: { arguments: args } });
            }
            if (flushedCalls.length > 0) {
              choice.delta = choice.delta || {};
              choice.delta.tool_calls = [...(choice.delta.tool_calls || []), ...flushedCalls];
              mutated = true;
            }
          }
        }
      }

      if (parsed.type === "response.function_call_arguments.done" && parsed.name && parsed.arguments !== undefined) {
        const norm = normalizeToolArguments(parsed.name, parsed.arguments, toolSchemaMap);
        if (norm !== parsed.arguments) {
          parsed.arguments = norm;
          mutated = true;
        }
      }

      if (parsed.type === "response.output_item.done" && parsed.item?.type === "function_call" && parsed.item.name && parsed.item.arguments !== undefined) {
        const norm = normalizeToolArguments(parsed.item.name, parsed.item.arguments, toolSchemaMap);
        if (norm !== parsed.item.arguments) {
          parsed.item.arguments = norm;
          mutated = true;
        }
      }

      return mutated;
    },

    flushPending() {
      if (argBuffers.size === 0) return null;
      const toolCalls = [];
      for (const idx of [...argBuffers.keys()]) {
        const args = drainEntry(idx);
        if (args) toolCalls.push({ index: idx, function: { arguments: args } });
      }
      if (toolCalls.length === 0) return null;
      return {
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        choices: [{ index: 0, delta: { tool_calls: toolCalls } }],
      };
    },
  };
}
