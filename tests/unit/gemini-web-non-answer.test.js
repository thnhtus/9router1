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
  // Live 2026-12-01, after the tool contract was stripped by the truncation clamp.
  "I don't have a bash tool or any local filesystem/command execution tools available in this " +
    "environment to check /Users/thanhtu1/persona/orca1 or run git status. If you paste the git " +
    "status output here, I can tell you which files are modified.",
  "There's no bash tool available in this conversation, so I can't check the repository. " +
    "Could you paste the output of git status?",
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

describe("isWebBoilerplateReply with the answer marker", () => {
  const marker = "abc123";

  it("drops any reply to a tool request that skips the marker", () => {
    // A phrasing nobody has written a regex for yet: the contract itself is the check.
    expect(
      isWebBoilerplateReply("Sure — but I have no way to reach a command runner from this window.", {
        hasTools: true,
        answerMarker: marker,
      })
    ).toBe(true);
  });

  it("keeps a reply that proves it received the contract", () => {
    expect(
      isWebBoilerplateReply("#gweb-abc123\n\nBranch: master, 3 files changed.", {
        hasTools: true,
        answerMarker: marker,
      })
    ).toBe(false);
  });

  it("stays inert when the executor has no marker in play", () => {
    expect(isWebBoilerplateReply("Branch: master", { hasTools: true, answerMarker: "" })).toBe(false);
    expect(isWebBoilerplateReply("Branch: master")).toBe(false);
    expect(isWebBoilerplateReply("### Branch list\n- master", { hasTools: true, answerMarker: "" })).toBe(false);
  });
});
