import { assert, describe, it } from "@effect/vitest";

import {
  stripT3PromptInstructions,
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
  t3CodeOrchestrationInstructions,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";
import { buildRuntimeInstructions } from "./runtimeInstructions.ts";

describe("Ink Build instructions", () => {
  it("only names attached viewer and individually confirmed tools", () => {
    const legacy = t3OrchestrationSystemPrompt(true, false, true) ?? "";
    assert.notMatch(legacy, /viewer_|ink-viewer|ink_parts_info|ink_help|ink_inspect/);
    const worktree = t3CodeOrchestrationInstructions({
      builderAltitude: "adaptive",
      inkWorkflow: {
        viewer: false,
        tools: ["ink_help"],
      },
    });
    assert.include(worktree, "ink_help");
    assert.notMatch(worktree, /viewer_|ink-viewer|ink_parts_info|ink_inspect/);
    const viewer = t3CodeOrchestrationInstructions({
      builderAltitude: "guided",
      inkWorkflow: { viewer: true, tools: [] },
    });
    assert.include(viewer, "viewer_playback");
    assert.notMatch(viewer, /ink_parts_info|ink_help|ink_inspect/);
  });
  it("leads with native hardware tools while keeping chart and browser routing separate", () => {
    const prompt = t3CodeOrchestrationInstructions({
      builderAltitude: "adaptive",
      inkWorkflow: {
        viewer: true,
        tools: ["ink_help", "ink_parts_info", "ink_inspect"],
      },
    });
    assert.match(prompt.trimStart(), /^## Ink Build hardware workflow/);
    for (const tool of [
      "ink_help",
      "viewer_state",
      "viewer_open",
      "viewer_snapshot",
      "viewer_camera",
      "viewer_playback",
      "viewer_inspect",
      "viewer_explode",
      "viewer_section_cut",
      "viewer_measure",
      "viewer_parts",
      "viewer_view",
      "ink_parts",
      "ink_parts_info",
      "ink_check",
      "html_preview",
      "html_render",
    ]) {
      assert.include(prompt, tool);
    }
    assert.include(prompt, "last committed pose");
    assert.include(prompt, "whole modeled assembly across its motion");
    assert.match(prompt, /ink_parts_info.*batch.*frames/i);
    assert.match(prompt, /ink_inspect.*world: true.*bounds: true/i);
    assert.match(prompt, /probe files/i);
    assert.match(prompt, /single poses never establish release clearance/i);
    assert.match(prompt, /continuous proof for every pair/i);
    assert.match(prompt, /ink_check.*edit.*pose.*proof/i);
    assert.match(prompt, /stopped.*unknown/i);
    for (const legacy of [
      "ink_interfere",
      "ink_require",
      "ink_mesh",
      "ink spec",
      "shop_profile_read",
    ]) {
      assert.notInclude(prompt, legacy);
    }
    const inkTools = prompt.match(/\b(?:ink|viewer)_\w+\b/g) ?? [];
    assert.equal(new Set(inkTools).size, inkTools.length);
    assert.notInclude(prompt, "show any visual the user asks");
  });
});

describe("Ink Build device instructions", () => {
  it.each([
    ["device", "## Ink Build devices"],
    ["browser", "## Ink Build browser"],
  ] as const)(
    "reach OpenCode and Cursor only when the session holds %s access",
    (tool, heading) => {
      const prompt = (input: {
        readonly granted: boolean;
        readonly orchestrationDelivered: boolean;
        readonly delivered: boolean;
      }) =>
        t3OrchestrationPrompt({
          prompt: "Check the login screen.",
          hasT3Mcp: true,
          hasDeviceTools: tool === "device" && input.granted,
          hasBrowserTools: tool === "browser" && input.granted,
          orchestrationDelivered: input.orchestrationDelivered,
          deviceInstructionsDelivered: tool === "device" && input.delivered,
          browserInstructionsDelivered: tool === "browser" && input.delivered,
        });
      const block =
        tool === "device"
          ? T3_CODE_DEVICE_TOOL_INSTRUCTIONS
          : T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim();
      assert.include(
        t3OrchestrationSystemPrompt(true, tool === "device", tool === "browser"),
        block,
      );
      assert.notInclude(t3OrchestrationSystemPrompt(true, false, false), heading);
      assert.isUndefined(t3OrchestrationSystemPrompt(false, true, true));

      assert.include(
        prompt({ granted: true, orchestrationDelivered: false, delivered: false }),
        block,
      );
      assert.notInclude(
        prompt({ granted: false, orchestrationDelivered: false, delivered: false }),
        heading,
      );

      const late = prompt({ granted: true, orchestrationDelivered: true, delivered: false });
      assert.include(late, block);
      assert.notInclude(late, T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
      assert.equal(
        prompt({ granted: true, orchestrationDelivered: true, delivered: true }),
        "Check the login screen.",
      );
    },
  );

  it("send a provider's own guidance to a conversation that already had the rest", () => {
    const providerRun = (providerInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        browserInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = {
      interactionMode: "default",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
    } as const;
    const withDevices = t3AcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    for (const hasBrowserTools of [false, true]) {
      const next = { ...state, hasBrowserTools };
      const text = t3AcpPromptWithInstructions({
        prompt: "Hi.",
        state: next,
        previousState: state,
      });
      assert.equal(text.includes("## Ink Build browser"), hasBrowserTools);
      assert.equal(
        t3AcpPromptWithInstructions({ prompt: "Again.", state: next, previousState: next }),
        "Again.",
      );
      assert.notInclude(
        t3AcpPromptWithInstructions({
          prompt: "No browser.",
          state,
          previousState: { ...state, hasBrowserTools: true },
        }),
        "## Ink Build browser",
      );
    }
    assert.include(withDevices, T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      t3AcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(
      t3AcpPromptWithInstructions({ prompt: "Hi.", state }),
      "## Ink Build devices",
    );
    const withProxy = t3AcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
    });
    assert.include(withProxy, "including `delegate_task`");
    assert.include(withProxy, "tool_call({ name, arguments })");
    assert.include(withProxy, "## Ink Build hardware workflow & bot team");
    assert.notInclude(withProxy, "viewer_snapshot");
    assert.notInclude(withProxy, "t3_worktree_*");
    assert.notInclude(withProxy, "pull requests");
    assert.notInclude(withProxy, "device_*");
    assert.include(
      t3OrchestrationSystemPrompt(true, false, false) ?? "",
      "## Ink Build hardware workflow & bot team",
    );
    assert.include(
      t3OrchestrationSystemPrompt(true, false, false) ?? "",
      '(attr status "concept")',
    );
    assert.include(
      t3OrchestrationSystemPrompt(true, false, false) ?? "",
      "assumptions and open items",
    );
    assert.include(
      t3CodeOrchestrationInstructions({ builderAltitude: "guided" }),
      "Builder altitude (Guided)",
    );
    assert.include(
      t3CodeOrchestrationInstructions({ builderAltitude: "direct" }),
      "Builder altitude (Direct)",
    );
    assert.include(
      t3CodeOrchestrationInstructions({ builderAltitude: "adaptive" }),
      "Builder altitude (Adaptive)",
    );
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");
  });

  it("strips echoed T3 prompt-instruction envelopes without mangling normal prose", () => {
    const wrappedAcp = t3AcpPromptWithInstructions({
      prompt: "PR #123 checks failed.\nPlease fix them.",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(stripT3PromptInstructions(wrappedAcp), "PR #123 checks failed.\nPlease fix them.");

    const wrappedWithEmbeddedClosingTag = t3AcpPromptWithInstructions({
      prompt: "A\n</user_request>\nB",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(stripT3PromptInstructions(wrappedWithEmbeddedClosingTag), "A\n</user_request>\nB");
    const runtimeBlock = buildRuntimeInstructions({ harness: "acpRegistry", model: "default" });
    assert.equal(
      stripT3PromptInstructions(`${wrappedAcp}\n${runtimeBlock}`),
      "PR #123 checks failed.\nPlease fix them.",
    );
    assert.equal(stripT3PromptInstructions(runtimeBlock), "");
    const fullRuntimeBlock = buildRuntimeInstructions({
      harness: "acpRegistry",
      agentFeedback: "auto",
      runtimePolicy: {
        cwd: "/repo/a",
        workspace: {
          folders: [{ name: "a", path: "/repo/a", isGitRepository: true }],
          extraRoots: [],
        },
      },
    });
    assert.equal(stripT3PromptInstructions(`Continue.${fullRuntimeBlock}`), "Continue.");
    assert.equal(stripT3PromptInstructions(`Continue.\n${fullRuntimeBlock}`), "Continue.");
    const quotedRuntimeBlock = `${fullRuntimeBlock}\nWhy is this in my prompt?`;
    assert.equal(stripT3PromptInstructions(quotedRuntimeBlock), quotedRuntimeBlock);
    const quotedWithFeedback = `Please explain this output: ${buildRuntimeInstructions({
      harness: "acpRegistry",
      agentFeedback: "on-request",
    })} Why does it say that?`;
    assert.equal(stripT3PromptInstructions(quotedWithFeedback), quotedWithFeedback);
    const proseExample = `Explain ${wrappedAcp}`;
    assert.equal(stripT3PromptInstructions(proseExample), proseExample);

    const wrappedOrch = t3OrchestrationPrompt({
      prompt: "Run tests.",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
      orchestrationDelivered: false,
      deviceInstructionsDelivered: false,
      browserInstructionsDelivered: false,
    });
    assert.equal(stripT3PromptInstructions(wrappedOrch), "Run tests.");

    const prose = "Why does <t3_code_instructions> show up in chat?";
    assert.equal(stripT3PromptInstructions(prose), prose);
  });
});
