import { describe, it, expect } from "vitest";
import {
  extractToolSchemaMap,
  normalizeToolArguments,
  normalizeResponseToolCalls,
  createStreamToolArgNormalizer,
} from "../../open-sse/utils/toolArgNormalizer.js";

const SAMPLE_TOOLS_OPENAI = [
  {
    type: "function",
    function: {
      name: "edit",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          edits: {
            type: "array",
            items: {
              type: "object",
              properties: {
                oldText: { type: "string" },
                newText: { type: "string" },
              },
            },
          },
        },
        required: ["path", "edits"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          content: { type: "string" },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "config",
      parameters: {
        type: "object",
        properties: {
          options: {
            anyOf: [
              {
                type: "object",
                properties: {
                  nestedList: { type: "array", items: { type: "string" } },
                },
              },
              { type: "null" },
            ],
          },
        },
      },
    },
  },
];

describe("toolArgNormalizer", () => {
  it("unwraps stringified array parameters when schema expects array", () => {
    const schemaMap = extractToolSchemaMap(SAMPLE_TOOLS_OPENAI);
    const raw = JSON.stringify({
      edits: JSON.stringify([{ oldText: "a", newText: "b" }]),
      path: "/src/UiV2Provider.tsx",
    });

    const normalized = JSON.parse(normalizeToolArguments("edit", raw, schemaMap));
    expect(Array.isArray(normalized.edits)).toBe(true);
    expect(normalized.edits).toEqual([{ oldText: "a", newText: "b" }]);
    expect(normalized.path).toBe("/src/UiV2Provider.tsx");
  });

  it("does NOT unwrap JSON strings when schema expects string (e.g. write.content)", () => {
    const schemaMap = extractToolSchemaMap(SAMPLE_TOOLS_OPENAI);
    const jsonFileContent = '[{"a": 1}]';
    const raw = JSON.stringify({
      path: "/tmp/data.json",
      content: jsonFileContent,
    });

    const normalized = JSON.parse(normalizeToolArguments("write", raw, schemaMap));
    expect(typeof normalized.content).toBe("string");
    expect(normalized.content).toBe(jsonFileContent);
  });

  it("unwraps nested stringified object and array inside anyOf schemas", () => {
    const schemaMap = extractToolSchemaMap(SAMPLE_TOOLS_OPENAI);
    const raw = JSON.stringify({
      options: JSON.stringify({ nestedList: JSON.stringify(["x", "y"]) }),
    });

    const normalized = JSON.parse(normalizeToolArguments("config", raw, schemaMap));
    expect(normalized.options).toEqual({ nestedList: ["x", "y"] });
  });

  it("extracts schemas and normalizes non-streaming responses across formats", () => {
    // Claude tool_use
    const claudeSchemaMap = extractToolSchemaMap([
      {
        name: "edit",
        input_schema: SAMPLE_TOOLS_OPENAI[0].function.parameters,
      },
    ]);
    const claudePayload = {
      type: "message",
      content: [
        {
          type: "tool_use",
          id: "toolu_1",
          name: "edit",
          input: { path: "/a.ts", edits: '[{"oldText":"1","newText":"2"}]' },
        },
      ],
    };
    normalizeResponseToolCalls(claudePayload, claudeSchemaMap);
    expect(claudePayload.content[0].input.edits).toEqual([{ oldText: "1", newText: "2" }]);

    // OpenAI Responses function_call
    const respSchemaMap = extractToolSchemaMap([
      {
        type: "function",
        name: "edit",
        parameters: SAMPLE_TOOLS_OPENAI[0].function.parameters,
      },
    ]);
    const respPayload = {
      object: "response",
      output: [
        {
          type: "function_call",
          name: "edit",
          arguments: JSON.stringify({ path: "/a.ts", edits: '[{"oldText":"1","newText":"2"}]' }),
        },
      ],
    };
    normalizeResponseToolCalls(respPayload, respSchemaMap);
    expect(JSON.parse(respPayload.output[0].arguments).edits).toEqual([{ oldText: "1", newText: "2" }]);
  });

  it("buffers and unwraps split streaming delta.tool_calls only for tools with structured params", () => {
    const schemaMap = extractToolSchemaMap(SAMPLE_TOOLS_OPENAI);
    const normalizer = createStreamToolArgNormalizer(schemaMap);

    // Scalar-only tool ("write") passes through without buffering
    const writeChunk = {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [{ index: 0, id: "c0", function: { name: "write", arguments: '{"path":' } }],
          },
        },
      ],
    };
    expect(normalizer.normalizeChunk(writeChunk)).toBe(false);
    expect(writeChunk.choices[0].delta.tool_calls[0].function.arguments).toBe('{"path":');

    // Structured tool ("edit") split across two chunks
    const editChunk1 = {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 1,
                id: "c1",
                type: "function",
                function: {
                  name: "edit",
                  arguments: '{"edits": "[{\\"oldText\\":\\"a\\",\\"newText\\":\\"b\\"}]", ',
                },
              },
            ],
          },
        },
      ],
    };
    expect(normalizer.normalizeChunk(editChunk1)).toBe(true);
    expect(editChunk1.choices[0].delta.tool_calls[0].function.arguments).toBe("");

    const editChunk2 = {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [{ index: 1, function: { arguments: '"path": "/a.ts"}' } }],
          },
        },
      ],
    };
    expect(normalizer.normalizeChunk(editChunk2)).toBe(true);
    expect(JSON.parse(editChunk2.choices[0].delta.tool_calls[0].function.arguments)).toEqual({
      edits: [{ oldText: "a", newText: "b" }],
      path: "/a.ts",
    });
    expect(normalizer.flushPending()).toBeNull();
  });

  it("normalizes response.function_call_arguments.done in Responses stream", () => {
    const schemaMap = extractToolSchemaMap(SAMPLE_TOOLS_OPENAI);
    const normalizer = createStreamToolArgNormalizer(schemaMap);

    const evt = {
      type: "response.function_call_arguments.done",
      name: "edit",
      arguments: JSON.stringify({ path: "/a.ts", edits: '[{"oldText":"x","newText":"y"}]' }),
    };
    expect(normalizer.normalizeChunk(evt)).toBe(true);
    expect(JSON.parse(evt.arguments).edits).toEqual([{ oldText: "x", newText: "y" }]);
  });
});
