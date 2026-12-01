import { describe, it, expect } from "vitest";
import { isWebBoilerplateReply, isToolDeflectionReply } from "../../open-sse/executors/gemini-web.js";

const toolDefs = [{ type: "function", function: { name: "bash", parameters: { type: "object" } } }];

// Live gemini-web replies to a request that carried a `bash` tool. Each one denies the
// capability and hands the command back to the user instead of calling the tool.
const LIVE_TOOL_DEFLECTIONS = [
  "I do not have access to your local filesystem or a shell/bash tool to check /Users/thanhtu1/persona/orca1.",
  "I don't have access to your local filesystem or a shell to inspect /Users/thanhtu1/persona/orca1 " +
    "directly.\n\nTo check which files are modified, run:\n\nBash\ngit -C /Users/thanhtu1/persona/orca1 " +
    "status --short\n\nIf you paste the command output here, I can summarize the modified files for you.",
  "I cannot check /Users/thanhtu1/persona/orca1 because I do not have access to your local filesystem or " +
    "shell environment (not verified). You can check modified files directly by running:\n\nBash\ngit status --short",
  "Tôi không có quyền truy cập vào file hệ thống nên không tự chạy được lệnh nào.",
];

describe("isToolDeflectionReply", () => {
  it("flags a capability denial that hides behind the command it tells the user to run", () => {
    for (const text of LIVE_TOOL_DEFLECTIONS) {
      expect(isToolDeflectionReply(text, toolDefs)).toBe(true);
      // The same paragraph in a plain chat request can be honest — never retried there.
      expect(isToolDeflectionReply(text, [])).toBe(false);
      expect(isToolDeflectionReply(text, undefined)).toBe(false);
    }
  });

  it("keeps a reply that actually emits the tool block", () => {
    expect(
      isToolDeflectionReply(
        "I don't have access to your filesystem.\n<tool name=\"bash\" nonce=\"k9\"><command>git status</command></tool>",
        toolDefs
      )
    ).toBe(false);
  });

  it("keeps real work and plain answers", () => {
    expect(isToolDeflectionReply("Đã chạy bash: git status --short trả về 3 file sửa đổi.", toolDefs)).toBe(false);
    expect(isToolDeflectionReply("Branch: master", toolDefs)).toBe(false);
    expect(isToolDeflectionReply("", toolDefs)).toBe(false);
    expect(isToolDeflectionReply(null, toolDefs)).toBe(false);
  });

  it("does not overlap the paste-the-material family", () => {
    // No capability denial: this is the `isNonAnswerReplyText` shape, not this one.
    expect(isToolDeflectionReply("Please paste the migration plan here and I'll summarize.", toolDefs)).toBe(false);
  });
});

describe("isWebBoilerplateReply", () => {
  it("covers the paste/context families but not the tool deflection", () => {
    expect(
      isWebBoilerplateReply(
        "Tôi không có quyền truy cập trực tiếp vào file hệ thống trong giao diện chat này. Bạn có thể " +
          "dán nội dung file migration plan vào đây để tôi đối chiếu."
      )
    ).toBe(true);
    // A bare denial with no ask is only actionable when tools were handed over; on its own it
    // stays a plain text reply (isToolDeflectionReply is the gated version).
    expect(isWebBoilerplateReply(LIVE_TOOL_DEFLECTIONS[0])).toBe(false);
    expect(isWebBoilerplateReply("Branch: master")).toBe(false);
  });
});
