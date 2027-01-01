/**
 * Ink Build's shop tools for bots: printers, slicing, prepared prints, the build checklist and
 * what the shop can do. Read-only except the checklist and prepared prints; a print only starts
 * when someone presses Start print in the Printers panel.
 */
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { loadCaller } from "../mcp/threadAccess.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import {
  type ChecklistPart,
  type ChecklistState,
  progressOf,
  readChecklistParts,
  readChecklistStates,
  writeChecklistStates,
} from "./checklist.ts";
import { printerModels, PrinterRefusal, refusal, unknownPrinter } from "./printersStore.ts";
import {
  activeShopRuntime,
  LIVE_VENDORS,
  readShopProfileFacts,
  type ShopRuntime,
} from "./shopContext.ts";
import { SliceFailed } from "./slicerBridge.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
};

const Material = Schema.Literals(["pla", "petg", "abs"]);
const PrinterModel = Schema.Literals(printerModels);
const Status = Schema.Literals([
  "idle",
  "printing",
  "paused",
  "preparing",
  "finished",
  "failed",
  "offline",
  "connecting",
  "unknown",
]);
const PartState = Schema.Literals(["todo", "ordered", "printed", "on_hand"]);

const Printer = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  model: PrinterModel,
  buildVolumeMm: Schema.NullOr(
    Schema.Struct({ x: Schema.Number, y: Schema.Number, z: Schema.Number }),
  ),
  status: Status,
  progressPercent: Schema.optionalKey(Schema.Number),
  remainingMinutes: Schema.optionalKey(Schema.Number),
  layer: Schema.optionalKey(Schema.Number),
  totalLayers: Schema.optionalKey(Schema.Number),
  job: Schema.optionalKey(Schema.String),
  nozzleC: Schema.optionalKey(Schema.Number),
  nozzleTargetC: Schema.optionalKey(Schema.Number),
  bedC: Schema.optionalKey(Schema.Number),
  bedTargetC: Schema.optionalKey(Schema.Number),
  preparedPrint: Schema.optionalKey(
    Schema.Struct({ file: Schema.String, expiresAt: Schema.String }),
  ),
});

const Slicers = Schema.Struct({ inkSlicer: Schema.Boolean, studio: Schema.Boolean });

const SliceResult = Schema.Struct({
  slicer: Schema.String,
  minutes: Schema.NullOr(Schema.Number),
  grams: Schema.NullOr(Schema.Number),
  layers: Schema.NullOr(Schema.Number),
  verified: Schema.NullOr(Schema.Boolean),
  warnings: Schema.Array(Schema.String),
});

const Progress = Schema.Struct({
  ready: Schema.Number,
  ordered: Schema.Number,
  total: Schema.NullOr(Schema.Number),
});

const ChecklistRow = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  state: PartState,
  vendor: Schema.optionalKey(Schema.String),
  quantity: Schema.optionalKey(Schema.Number),
  printable: Schema.optionalKey(Schema.Boolean),
});

const ListPrintersTool = Tool.make("ink_list_printers", {
  ...shared,
  description:
    "Connected 3D printers with live status, progress, temperatures and build volume. Pass printerId for one.",
  parameters: Schema.Struct({ printerId: Schema.optionalKey(Schema.String) }),
  success: Schema.Struct({ printers: Schema.Array(Printer), slicers: Slicers }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const SlicePartTool = Tool.make("ink_slice_part", {
  ...shared,
  description:
    "Dry-run slice a project .ink (Ink Slicer, Beta) or .stl (Bambu Studio/OrcaSlicer) for a printer or model. Returns time, grams, layers and print risks. Never prints.",
  parameters: Schema.Struct({
    file: Schema.String.annotate({ description: "Path in the project." }),
    printerId: Schema.optionalKey(Schema.String),
    printerModel: Schema.optionalKey(PrinterModel),
    material: Schema.optionalKey(Material),
  }),
  success: SliceResult,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const PreparePrintTool = Tool.make("ink_prepare_print", {
  ...shared,
  description:
    "Slice a project file for a printer and hold it. Only when asked to print. Never prints: the user presses Start print in the Printers panel once printer.status is idle or finished.",
  parameters: Schema.Struct({
    file: Schema.String,
    printerId: Schema.String,
    material: Schema.optionalKey(Material),
  }),
  success: Schema.Struct({
    status: Schema.Literal("awaiting_confirmation"),
    printer: Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      model: PrinterModel,
      status: Status,
    }),
    file: Schema.String,
    material: Schema.String,
    slice: SliceResult,
    expiresAt: Schema.String,
  }),
})
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GetChecklistTool = Tool.make("ink_get_build_checklist", {
  ...shared,
  description:
    "This project's build checklist: each part's state (todo, ordered, printed, on_hand).",
  parameters: Schema.Struct({ state: Schema.optionalKey(PartState) }),
  success: Schema.Struct({ progress: Progress, parts: Schema.Array(ChecklistRow) }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const UpdateChecklistTool = Tool.make("ink_update_build_checklist", {
  ...shared,
  description:
    "Set parts' build state when the user says so. Pick parts by name or key, by vendor, or both.",
  parameters: Schema.Struct({
    state: PartState,
    parts: Schema.optionalKey(Schema.Array(Schema.String)),
    vendor: Schema.optionalKey(Schema.String),
  }),
  success: Schema.Struct({ progress: Progress, updated: Schema.Array(ChecklistRow) }),
})
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ShopCapabilitiesTool = Tool.make("ink_shop_capabilities", {
  ...shared,
  description:
    "Shop Profile capabilities and region, what vendors answer live (needs Ink sign-in and user OK), printers, slicers.",
  success: Schema.Struct({
    profile: Schema.NullOr(Schema.String),
    capabilities: Schema.Array(Schema.String),
    sourcingRegion: Schema.Literals(["us", "eu", "asia", "any"]),
    vendors: Schema.Struct({
      liveWithInkAccount: Schema.Struct({
        quotes: Schema.Array(Schema.String),
        estimates: Schema.Array(Schema.String),
        stockAndPrices: Schema.Array(Schema.String),
        preflight: Schema.Array(Schema.String),
      }),
    }),
    printers: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        model: PrinterModel,
        status: Status,
      }),
    ),
    slicers: Slicers,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

export const InkShopToolkit = Toolkit.make(
  ListPrintersTool,
  SlicePartTool,
  PreparePrintTool,
  GetChecklistTool,
  UpdateChecklistTool,
  ShopCapabilitiesTool,
);

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const runtimeOrFail = Effect.suspend(() => {
  const runtime = activeShopRuntime();
  return runtime
    ? Effect.succeed(runtime)
    : Effect.fail(
        new OrchestratorMcpFailure({
          code: "provider_unavailable",
          message: "Ink Build's shop is not running on this server.",
        }),
      );
});

const isRefusal = Schema.is(PrinterRefusal);
const isSliceFailure = Schema.is(SliceFailed);

/** Runs shop work, turning its refusals into messages a bot can act on. */
const attempt = <A>(work: () => Promise<A> | A, fallback: string) =>
  Effect.tryPromise({
    try: async () => work(),
    catch: (error) =>
      refuse(
        isRefusal(error)
          ? error.message
          : isSliceFailure(error)
            ? `Slicing failed: ${error.message}`
            : fallback,
      ),
  });

/** The calling thread's project and the folder its files live in. */
const callerProject = Effect.gen(function* () {
  const runtime = yield* runtimeOrFail;
  const { caller } = yield* loadCaller();
  if (!caller)
    return yield* new OrchestratorMcpFailure({
      code: "target_required",
      message: "Call this from an Ink Build thread.",
    });
  const root = caller.worktreePath ?? (yield* runtime.resolveProjectRoot(caller.projectId));
  return { runtime, projectId: caller.projectId as string, root };
});

const slicers = (runtime: ShopRuntime) =>
  attempt(async () => {
    const found = await runtime.printers.slicers();
    return { inkSlicer: found.ink, studio: found.studio };
  }, "Could not check installed slicers.");

const STATE_OUT: Record<ChecklistState, "ordered" | "printed" | "on_hand"> = {
  ordered: "ordered",
  printed: "printed",
  onHand: "on_hand",
};
const STATE_IN: Record<"ordered" | "printed" | "on_hand", ChecklistState> = {
  ordered: "ordered",
  printed: "printed",
  on_hand: "onHand",
};

function row(
  part: ChecklistPart | { key: string; name: string },
  state: ChecklistState | undefined,
) {
  return {
    key: part.key,
    name: part.name,
    state: state ? STATE_OUT[state] : ("todo" as const),
    ...("vendor" in part && part.vendor ? { vendor: part.vendor } : {}),
    ...("quantity" in part ? { quantity: part.quantity, printable: part.printable } : {}),
  };
}

const fold = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Finds the parts a request names: exact key, then whole name, then a unique name fragment.
 * Throws a message listing what did not match or matched too many.
 */
export function selectChecklistParts(
  parts: ReadonlyArray<ChecklistPart>,
  names: ReadonlyArray<string> | undefined,
  vendor: string | undefined,
): ChecklistPart[] {
  if (vendor !== undefined && !vendor.trim()) throw refusal("The vendor name is blank.");
  if (names?.some((name) => !name.trim())) throw refusal("A part name is blank.");
  let pool = [...parts];
  if (vendor !== undefined) {
    const wanted = fold(vendor);
    pool = pool.filter((part) => part.vendor !== null && fold(part.vendor).includes(wanted));
    if (pool.length === 0) throw refusal(`No parts from a vendor matching "${vendor}".`);
  }
  if (names === undefined || names.length === 0) {
    if (vendor === undefined) throw refusal("Name the parts, a vendor, or both.");
    return pool;
  }
  const picked = new Map<string, ChecklistPart>();
  const problems: string[] = [];
  for (const name of names) {
    const wanted = fold(name);
    const exact = pool.filter((part) => part.key === name || fold(part.name) === wanted);
    const found =
      exact.length > 0 ? exact : pool.filter((part) => fold(part.name).includes(wanted));
    if (found.length === 0) problems.push(`"${name}" matched no part`);
    else if (found.length > 1 && exact.length === 0)
      problems.push(
        `"${name}" matched ${found.length} parts: ${found
          .slice(0, 6)
          .map((part) => part.name)
          .join(", ")}`,
      );
    else for (const part of found) picked.set(part.key, part);
  }
  if (problems.length > 0) throw refusal(`${problems.join("; ")}. Nothing changed.`);
  return [...picked.values()];
}

const NO_PARTS =
  "Ink Build has not listed this project's parts yet. Ask the user to open the Parts panel once.";

export const layer = McpToolAccess.toLayer(InkShopToolkit, {
  ink_list_printers: McpToolAccess.reads(({ printerId }) =>
    Effect.gen(function* () {
      const runtime = yield* runtimeOrFail;
      const printers = yield* attempt(
        () => runtime.printers.views({ waitMs: 3000 }),
        "Could not read printers.",
      );
      const shown = printerId === undefined ? printers : printers.filter((p) => p.id === printerId);
      if (printerId !== undefined && shown.length === 0)
        return yield* refuse(unknownPrinter(printers.length).message);
      return { printers: shown, slicers: yield* slicers(runtime) };
    }),
  ),
  ink_slice_part: McpToolAccess.readsAsCaller(({ file, printerId, printerModel, material }) =>
    Effect.gen(function* () {
      const { runtime, root } = yield* callerProject;
      if (!root) return yield* refuse("This project has no folder to slice from.");
      const configured = runtime.printers.store.list();
      const printer =
        printerId === undefined ? undefined : configured.find((p) => p.id === printerId);
      if (printerId !== undefined && !printer)
        return yield* refuse(unknownPrinter(configured.length).message);
      const model = printer?.model ?? printerModel ?? "X1C";
      const job = yield* attempt(
        () => runtime.printers.dryRun(root, file, { model }, material ?? "pla"),
        "Could not slice that file.",
      );
      return job.stats;
    }),
  ),
  ink_prepare_print: McpToolAccess.actsAsCaller(({ file, printerId, material }) =>
    Effect.gen(function* () {
      const { runtime, projectId, root } = yield* callerProject;
      if (!root) return yield* refuse("This project has no folder to slice from.");
      const prepared = yield* attempt(
        () => runtime.printers.prepare(root, projectId, file, printerId, material ?? "pla"),
        "Could not prepare that print. Nothing was prepared.",
      );
      // Whether Start print can go ahead now, or only once the printer is back or free.
      const views = yield* attempt(
        () => runtime.printers.views({ waitMs: 3000 }),
        "Could not read printers.",
      ).pipe(Effect.orElseSucceed(() => []));
      // The panel can discard or claim this print, or a newer slice can replace it while we wait.
      if (runtime.printers.prepared(printerId)?.token !== prepared.token)
        return yield* refuse(
          "That print is no longer waiting for confirmation. Check the Printers panel.",
        );
      const status = views.find((view) => view.id === prepared.printer.id)?.status ?? "unknown";
      return {
        status: "awaiting_confirmation" as const,
        printer: { ...prepared.printer, status },
        file: prepared.file,
        material: prepared.material,
        slice: prepared.stats,
        expiresAt: prepared.expiresAt,
      };
    }),
  ),
  ink_get_build_checklist: McpToolAccess.readsAsCaller(({ state }) =>
    Effect.gen(function* () {
      const { runtime, projectId } = yield* callerProject;
      const { states, parts } = yield* attempt(
        () => ({
          states: readChecklistStates(runtime.baseDir, projectId),
          parts: readChecklistParts(runtime.baseDir, projectId),
        }),
        "Could not read the build checklist.",
      );
      const progress = progressOf(states, parts);
      const rows = parts
        ? parts.map((part) => row(part, states.get(part.key)))
        : [...states].map(([key, value]) => row({ key, name: key }, value));
      return {
        progress,
        parts: state === undefined ? rows : rows.filter((entry) => entry.state === state),
      };
    }),
  ),
  ink_update_build_checklist: McpToolAccess.actsAsCaller(({ state, parts, vendor }) =>
    Effect.gen(function* () {
      const { runtime, projectId } = yield* callerProject;
      return yield* attempt(() => {
        const listed = readChecklistParts(runtime.baseDir, projectId);
        if (!listed) throw refusal(NO_PARTS);
        const chosen = selectChecklistParts(listed, parts, vendor);
        const next = state === "todo" ? null : STATE_IN[state];
        const states = writeChecklistStates(
          runtime.baseDir,
          projectId,
          chosen.map((part) => ({ part: part.key, state: next })),
        );
        return {
          progress: progressOf(states, listed),
          updated: chosen.map((part) => row(part, states.get(part.key))),
        };
      }, "Could not update the build checklist.");
    }),
  ),
  ink_shop_capabilities: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const runtime = yield* runtimeOrFail;
      const { caller } = yield* loadCaller();
      const root = caller
        ? (caller.worktreePath ?? (yield* runtime.resolveProjectRoot(caller.projectId)))
        : null;
      const profile = readShopProfileFacts(root);
      const printers = yield* attempt(() => runtime.printers.views(), "Could not read printers.");
      return {
        profile: profile.name,
        capabilities: profile.capabilities,
        sourcingRegion: profile.region,
        vendors: {
          liveWithInkAccount: LIVE_VENDORS,
        },
        printers: printers.map(({ id, name, model, status }) => ({ id, name, model, status })),
        slicers: yield* slicers(runtime),
      };
    }),
  ),
});
