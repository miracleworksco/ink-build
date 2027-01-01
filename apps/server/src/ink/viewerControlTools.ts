/**
 * The agent's hands on Ink Build's live viewer: every control on the viewer's tool bar, as typed
 * tools. Each call goes to the tab showing the calling thread's model, changes the same state as
 * the user's own clicks (so the matching button lights up and its slider is live), and answers with
 * the viewer's state afterwards. A tab showing another model revision refuses.
 */
import type { InkViewerControlCommand } from "@t3tools/contracts/inkViewerControl";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { runningInkEngineFor } from "./InkEngineService.ts";
import { sendViewerControl } from "./viewerControl.ts";

const Vec3 = Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite]);
const Axis = Schema.Literals(["x", "y", "z"]);
const Fraction = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));

const SectionCutState = Schema.Struct({
  active: Schema.Boolean,
  axis: Axis,
  positionMm: Schema.NullOr(Schema.Finite),
  offsetMm: Schema.NullOr(Schema.Finite),
  normalized: Schema.NullOr(Schema.Finite),
  flipped: Schema.Boolean,
  rangeMm: Schema.NullOr(Schema.Tuple([Schema.Finite, Schema.Finite])),
});

const ViewerState = Schema.Struct({
  bundleRevision: Schema.Finite,
  explode: Schema.Struct({ open: Schema.Boolean, factor: Schema.Finite }),
  sectionCut: SectionCutState,
  selected: Schema.Array(Schema.String),
  isolated: Schema.Boolean,
  hidden: Schema.Array(Schema.String),
  measuring: Schema.Boolean,
});

const Measurement = Schema.Struct({
  distanceMm: Schema.Finite,
  dxMm: Schema.Finite,
  dyMm: Schema.Finite,
  dzMm: Schema.Finite,
  from: Schema.Struct({ part: Schema.NullOr(Schema.String), pointMm: Vec3 }),
  to: Schema.Struct({ part: Schema.NullOr(Schema.String), pointMm: Vec3 }),
  basis: Schema.Literals(["center", "gap", "points"]),
  note: Schema.String,
});

const Result = Schema.Struct({
  state: ViewerState,
  measurement: Schema.optionalKey(Measurement),
  unmatched: Schema.optionalKey(Schema.Array(Schema.String)),
});

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  success: Result,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
  ],
};

const Parts = Schema.Array(Schema.String.check(Schema.isMinLength(1))).annotate({
  description: "Instance paths, part names or sub-assemblies, as in Parts.",
});

const ExplodeTool = Tool.make("viewer_explode", {
  ...shared,
  description:
    "Explode the model in the user's live Ink Build viewer, or collapse it with factor 0. Sub-assemblies move out together, then their parts spread. Lights Explode and its slider for the user. Only the drawing moves: measurements stay as assembled.",
  parameters: Schema.Struct({
    factor: Fraction.annotate({
      description: "0 (assembled) to 1. The button's default is 0.6.",
    }),
  }),
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SectionCutTool = Tool.make("viewer_section_cut", {
  ...shared,
  description:
    "Cut the user's live view across an axis as Section cut does, or `clear` it. A new cut starts mid-model. Move it with `offsetMm` from the mid-plane or `normalized` (0 low side, 1 high side).",
  parameters: Schema.Struct({
    axis: Schema.optionalKey(Axis.annotate({ description: "Default: the current axis." })),
    offsetMm: Schema.optionalKey(
      Schema.Finite.annotate({ description: "Signed mm from the mid-plane." }),
    ),
    normalized: Schema.optionalKey(Fraction),
    flipped: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Keep the negative side." }),
    ),
    clear: Schema.optionalKey(Schema.Boolean),
  }),
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const MeasureTool = Tool.make("viewer_measure", {
  ...shared,
  description:
    "Measure between two parts or points in the user's live viewer and draw it there. Returns distanceMm and dx/dy/dz. Parts use their assembled bounding boxes: `center` (default) between box centers or `gap` between boxes, a lower bound on clearance. Neither is surface clearance. `clear` removes it.",
  parameters: Schema.Struct({
    fromPart: Schema.optionalKey(Schema.String),
    fromPointMm: Schema.optionalKey(Vec3),
    toPart: Schema.optionalKey(Schema.String),
    toPointMm: Schema.optionalKey(Vec3),
    basis: Schema.optionalKey(Schema.Literals(["center", "gap"])),
    clear: Schema.optionalKey(Schema.Boolean),
  }),
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const PartsTool = Tool.make("viewer_parts", {
  ...shared,
  description:
    "Change which parts the user sees, as the selection pill does: `select` (replaces the selection), `isolate` (ghost the rest; without parts, the current selection), `hide`, `show`, `show_all` (unhide and unghost) or `clear_selection`.",
  parameters: Schema.Struct({
    action: Schema.Literals(["select", "isolate", "hide", "show", "show_all", "clear_selection"]),
    parts: Schema.optionalKey(Parts),
  }),
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ViewTool = Tool.make("viewer_view", {
  ...shared,
  description:
    "Turn the user's live view as the view cube does: a standard view, `home`, or `selection` to frame the selected parts. Use viewer_camera for a named part or an exact pose.",
  parameters: Schema.Struct({
    view: Schema.Literals([
      "front",
      "back",
      "left",
      "right",
      "top",
      "bottom",
      "iso",
      "home",
      "selection",
    ]),
  }),
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const InkViewerControlToolkit = Toolkit.make(
  ExplodeTool,
  SectionCutTool,
  MeasureTool,
  PartsTool,
  ViewTool,
);

const failure = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/** Sends one command to the viewer showing the calling thread's project. */
const control = Effect.fn("InkViewerControl.control")(function* (command: InkViewerControlCommand) {
  const invocation = yield* McpInvocationContext.McpInvocationContext;
  const scope = yield* McpInvocationContext.requireThreadScope(invocation, "The 3D viewer");
  const threadId = scope.thread.threadId;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
  const project = shell
    ? Option.getOrUndefined(
        yield* projects.getById(shell.projectId).pipe(Effect.orElseSucceed(() => Option.none())),
      )
    : undefined;
  // The stage runs one engine per project, at its root, whichever worktree the thread uses.
  const engine = project ? runningInkEngineFor(project.workspaceRoot) : null;
  if (!engine)
    return yield* failure(
      "Ink Build's 3D viewer is not open on this thread's project. Ask the user to open the project in Ink Build.",
    );
  const state = yield* engine.probeEngineJson("/state");
  const outcome = yield* Effect.promise(() => sendViewerControl(engine, threadId, command, state));
  if (!outcome.ok) return yield* failure(outcome.message);
  return outcome.result as typeof Result.Type;
});

export const layer = McpToolAccess.toLayer(InkViewerControlToolkit, {
  viewer_explode: McpToolAccess.readsAsCaller(({ factor }) => control({ kind: "explode", factor })),
  viewer_section_cut: McpToolAccess.readsAsCaller((input) =>
    input.offsetMm !== undefined && input.normalized !== undefined && !input.clear
      ? Effect.fail(failure("Give offsetMm or normalized, not both."))
      : control({ kind: "section_cut", ...input }),
  ),
  viewer_measure: McpToolAccess.readsAsCaller((input) => {
    if (input.clear) return control({ kind: "measure", clear: true });
    if (
      (input.fromPart !== undefined && input.fromPointMm !== undefined) ||
      (input.toPart !== undefined && input.toPointMm !== undefined)
    )
      return Effect.fail(failure("Give each end as a part or a point, not both."));
    const end = (part: string | undefined, pointMm: typeof Vec3.Type | undefined) =>
      part !== undefined ? { part } : pointMm !== undefined ? { pointMm } : undefined;
    const from = end(input.fromPart, input.fromPointMm);
    const to = end(input.toPart, input.toPointMm);
    if (!from || !to)
      return Effect.fail(
        failure("Give one start (fromPart or fromPointMm) and one end (toPart or toPointMm)."),
      );
    return control({
      kind: "measure",
      from,
      to,
      ...(input.basis ? { basis: input.basis } : {}),
    });
  }),
  viewer_parts: McpToolAccess.readsAsCaller(({ action, parts }) =>
    control({ kind: "parts", action, ...(parts ? { parts } : {}) }),
  ),
  viewer_view: McpToolAccess.readsAsCaller(({ view }) => control({ kind: "view", view })),
});
