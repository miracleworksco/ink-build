import { describe, expect, it } from "vite-plus/test";

import {
  T3_MCP_TOOL_NAMES,
  resolveT3McpSummaryAction,
  resolveT3McpToolPresentation,
} from "./t3McpToolPresentation.ts";

describe("resolveT3McpToolPresentation", () => {
  it("names a viewer call by what it did, not by the tool's default", () => {
    const name = (tool: string, input: unknown) =>
      resolveT3McpToolPresentation(`mcp__t3-code__${tool}`, input)?.displayName;
    expect(name("viewer_parts", { action: "hide", parts: ["A"] })).toBe("Hide parts in 3D");
    expect(name("viewer_parts", { action: "isolate" })).toBe("Isolate parts in 3D");
    expect(name("viewer_parts", { action: "select", parts: ["A"] })).toBe("Select parts in 3D");
    expect(name("viewer_parts", { action: "show_all" })).toBe("Show all parts in 3D");
    expect(name("viewer_parts", { action: "clear_selection" })).toBe("Clear the 3D selection");
    expect(name("viewer_parts", { action: "show", parts: ["A"] })).toBe("Show parts in 3D");
    expect(name("viewer_parts", { action: "toString" })).toBe("Show parts in 3D");
    expect(name("viewer_explode", { factor: 0 })).toBe("Collapse the 3D model");
    expect(name("viewer_explode", { factor: 0.5 })).toBe("Explode the 3D model");
    expect(name("viewer_section_cut", { clear: true })).toBe("Clear the section cut");
    expect(name("viewer_section_cut", { axis: "z" })).toBe("Cut a section in 3D");
    expect(name("viewer_measure", { clear: true })).toBe("Clear a 3D measurement");
    expect(name("viewer_measure", { from: "A", to: "B" })).toBe("Measure in 3D");
  });

  it("recognizes every T3 tool across provider prefixes and completion suffixes", () => {
    for (const tool of T3_MCP_TOOL_NAMES) {
      const presentation = resolveT3McpToolPresentation(tool);
      for (const prefix of [
        "mcp__t3-code__",
        "mcp__t3_code__",
        "mcp__t3code__",
        "T3-code.",
        "t3code.",
        "t3-code-direct.",
        "mcp__t3_code_direct__",
        "t3_code/",
        "t3code:",
        "mcp_t3-code_",
        "T3 Code ",
        "t3-code · ",
      ]) {
        expect(resolveT3McpToolPresentation(`${prefix}${tool} completed`), tool).toEqual(
          presentation,
        );
      }
      expect(resolveT3McpToolPresentation(`mcp__another-server__${tool}`), tool).toBeNull();
    }
  });
});

describe("resolveT3McpSummaryAction", () => {
  it("summarizes an action tool by the action each call ran", () => {
    expect(resolveT3McpSummaryAction("mcp__t3-code__t3_queue", { action: "list" })).toBe(
      "queue-list",
    );
    expect(resolveT3McpSummaryAction("t3_queue", { action: "edit" })).toBe("queue-edit");
    expect(resolveT3McpSummaryAction("t3_thread_transfer", { action: "status" })).toBe(
      "thread-transfers",
    );
    expect(resolveT3McpSummaryAction("t3_thread_configure", {})).toBe("thread-configuration");
    expect(
      resolveT3McpSummaryAction("t3_thread_configure", {
        toolName: "t3_thread_configure",
        args: { modelSelection: { provider: "codex", model: "gpt-5" } },
      }),
    ).toBe("thread-configure");
    expect(resolveT3McpSummaryAction("schedule_task", { scheduledTaskId: "task-1" })).toBe(
      "schedule-update",
    );
    expect(resolveT3McpSummaryAction("delegate_task", { task: "x" })).toBe("delegate");
  });
});
