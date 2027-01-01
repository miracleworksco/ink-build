import { describe, expect, it, vi } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  InkViewerControlEvent,
  InkViewerControlResult,
} from "@t3tools/contracts/inkViewerControl";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { liveThreadsLayer } from "../mcp/McpToolAccess.testkit.ts";
import * as ProjectService from "../project/ProjectService.ts";
import type { InkProjectEngineHandle } from "./engine/types.ts";
import { sendViewerControl, settleViewerControlReply } from "./viewerControl.ts";
import { InkViewerControlToolkit, layer as viewerToolsLayer } from "./viewerControlTools.ts";

const READY = { build: { state: "ok" }, bundleRevision: 7, instanceId: "engine-a" };

const RESULT: InkViewerControlResult = {
  state: {
    bundleRevision: 7,
    explode: { open: true, factor: 0.4 },
    sectionCut: {
      active: false,
      axis: "y",
      positionMm: null,
      offsetMm: null,
      normalized: null,
      flipped: false,
      rangeMm: null,
    },
    selected: [],
    isolated: false,
    hidden: [],
    measuring: false,
  },
};

/**
 * An engine whose event stream has `tabs` listeners; each answer runs as the event is published.
 * `/state` polls return `states` in order, then the last one forever.
 */
function engine(
  tabs: number,
  answer?: (event: InkViewerControlEvent) => void,
  states: readonly (Record<string, unknown> | null)[] = [READY],
) {
  const published: InkViewerControlEvent[] = [];
  let polls = 0;
  const handle = {
    publishEvent: vi.fn((payload: Record<string, unknown>) => {
      const event = payload as unknown as InkViewerControlEvent;
      published.push(event);
      answer?.(event);
      return tabs;
    }),
    probeEngineJson: vi.fn(() => Effect.sync(() => states[Math.min(polls++, states.length - 1)]!)),
  } as unknown as InkProjectEngineHandle;
  return { handle, published, polls: () => polls };
}

describe("sendViewerControl", () => {
  it("stamps the command with the served revision and returns the showing tab's result", async () => {
    const { handle, published } = engine(2, (event) => {
      // One tab shows another chat; the other applies the command.
      settleViewerControlReply({ request_id: event.request_id, ok: false, reason: "other_chat" });
      settleViewerControlReply({ request_id: event.request_id, ok: true, result: RESULT });
    });
    const outcome = await sendViewerControl(
      handle,
      "thread-1",
      { kind: "explode", factor: 0.4 },
      READY,
    );
    expect(outcome).toEqual({ ok: true, result: RESULT });
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      type: "viewer_control",
      origin: "thread-1",
      bundle_revision: 7,
      instance_id: "engine-a",
      command: { kind: "explode", factor: 0.4 },
    });
    // A late reply finds nothing waiting.
    expect(
      settleViewerControlReply({ request_id: published[0]!.request_id, ok: true, result: RESULT }),
    ).toBe(false);
  });

  it("explains the most useful refusal once every tab has refused", async () => {
    const { handle } = engine(2, (event) => {
      settleViewerControlReply({ request_id: event.request_id, ok: false, reason: "other_chat" });
      settleViewerControlReply({
        request_id: event.request_id,
        ok: false,
        reason: "stale_model",
        detail: "The viewer shows revision 6, not 7.",
      });
    });
    const outcome = await sendViewerControl(handle, "t", { kind: "view", view: "top" }, READY);
    expect(outcome.ok).toBe(false);
    expect(!outcome.ok && outcome.message).toMatch(/revision 6, not 7.*Try again/);
  });

  it("waits out a build in flight, then sends to the revision it settled on", async () => {
    const building = { build: { state: "building" }, bundleRevision: 6, instanceId: "engine-a" };
    const { handle, published, polls } = engine(
      1,
      (event) =>
        settleViewerControlReply({ request_id: event.request_id, ok: true, result: RESULT }),
      [building, READY],
    );
    const outcome = await sendViewerControl(handle, "t", { kind: "view", view: "top" }, building);
    expect(outcome).toEqual({ ok: true, result: RESULT });
    expect(polls()).toBe(2);
    expect(published).toHaveLength(1);
    expect(published[0]!.bundle_revision).toBe(7);
  });

  it("refuses a build that outlasts the wait, without publishing", async () => {
    const building = { build: { state: "building" }, bundleRevision: 3 };
    const { handle, published, polls } = engine(1, undefined, [building]);
    const outcome = await sendViewerControl(
      handle,
      null,
      { kind: "explode", factor: 0 },
      building,
      10_000,
      600,
    );
    expect(!outcome.ok && outcome.message).toMatch(/still building after 1 s/);
    expect(polls()).toBeGreaterThanOrEqual(2);
    expect(published).toHaveLength(0);
  });

  it("refuses without publishing while the model builds, failed, or is not open", async () => {
    for (const [state, message] of [
      [{ build: { state: "building" }, bundleRevision: 3 }, /still building/],
      [{ build: { state: "failed", message: "x" }, bundleRevision: 3 }, /build failed/],
      [{ build: { state: "empty" } }, /No model is open/],
      [null, /not answering/],
    ] as const) {
      const { handle, published } = engine(1, undefined, [state]);
      const outcome = await sendViewerControl(
        handle,
        null,
        { kind: "explode", factor: 0 },
        state as Record<string, unknown> | null,
        10_000,
        0,
      );
      expect(!outcome.ok && outcome.message).toMatch(message);
      expect(published).toHaveLength(0);
    }
  });

  it("says when no Ink Build window watches the project", async () => {
    const { handle } = engine(0);
    const outcome = await sendViewerControl(
      handle,
      "t",
      { kind: "parts", action: "show_all" },
      READY,
    );
    expect(!outcome.ok && outcome.message).toMatch(/No Ink Build window/);
  });

  it("gives up at the deadline when no tab answers", async () => {
    const { handle } = engine(1);
    const outcome = await sendViewerControl(handle, "t", { kind: "view", view: "home" }, READY, 20);
    expect(!outcome.ok && outcome.message).toMatch(/did not answer in time/);
  });

  it("ignores malformed and unknown replies", () => {
    expect(settleViewerControlReply(null)).toBe(false);
    expect(settleViewerControlReply({ request_id: 4 })).toBe(false);
    expect(settleViewerControlReply({ request_id: "never-asked", ok: true, result: {} })).toBe(
      false,
    );
  });
});

describe("viewer tools", () => {
  // A thread whose project Ink Build has no engine for: anything reaching the viewer stops there.
  const layer = McpToolAccess.HandlersLayer.layer(viewerToolsLayer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("environment:viewer"),
          requestNamespace: "provider:viewer",
          thread: {
            threadId: ThreadId.make("thread:viewer"),
            providerSessionId: "provider:viewer",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          capabilities: new Set(["orchestration" as const]),
          issuedAt: 0,
        }),
        liveThreadsLayer,
        Layer.succeed(
          ProjectService.ProjectService,
          ProjectService.ProjectService.of({
            getById: () => Effect.succeedNone,
          } as unknown as ProjectService.ProjectService["Service"]),
        ),
      ),
    ),
  );
  const call = (name: keyof typeof InkViewerControlToolkit.tools, params: object) =>
    Effect.gen(function* () {
      const toolkit = yield* InkViewerControlToolkit;
      const results = yield* toolkit
        .handle(name as never, params as never)
        .pipe(Stream.unwrap, Stream.runCollect);
      const last = results.at(-1)!;
      return {
        failed: last.isFailure,
        message: (last.result as { message?: string }).message ?? "",
      };
    });

  it.effect("refuses arguments that contradict each other before touching the viewer", () =>
    Effect.gen(function* () {
      expect(yield* call("viewer_section_cut", { offsetMm: 4, normalized: 0.5 })).toEqual({
        failed: true,
        message: "Give offsetMm or normalized, not both.",
      });
      expect(
        yield* call("viewer_measure", { fromPart: "Base", fromPointMm: [0, 0, 0], toPart: "Arm" }),
      ).toEqual({ failed: true, message: "Give each end as a part or a point, not both." });
      expect(yield* call("viewer_measure", { fromPart: "Base" })).toEqual({
        failed: true,
        message: "Give one start (fromPart or fromPointMm) and one end (toPart or toPointMm).",
      });
      // Clearing ignores the rest, and a well-formed call reaches the (absent) viewer.
      for (const [name, params] of [
        ["viewer_section_cut", { clear: true, offsetMm: 4, normalized: 0.5 }],
        ["viewer_measure", { fromPart: "Base", toPointMm: [0, 0, 10] }],
        ["viewer_explode", { factor: 0.6 }],
        ["viewer_parts", { action: "show_all" }],
        ["viewer_view", { view: "iso" }],
      ] as const)
        expect(yield* call(name, params)).toEqual({
          failed: true,
          message:
            "Ink Build's 3D viewer is not open on this thread's project. Ask the user to open the project in Ink Build.",
        });
    }).pipe(Effect.provide(layer)),
  );
});
