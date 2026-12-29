import { expect, it } from "vite-plus/test";
import type { EngineEvent, EngineStateDto } from "../vendor/engine-dto";
import { modelMass } from "../inkMass";

// Captured from ink engine /state and the initial /events frame for a
// 20 × 10 × 5 mm aluminum block. Local paths, URL and examples removed.
const state = {
  engineProtocol: 1,
  instanceId: "eeacd357de0447c8a33b5ad45c75f4cf",
  revision: 7,
  project: "/test",
  file: "model.ink",
  fileAbs: "/test/model.ink",
  sourceFingerprint: "129557f1c2c9184f30961fce06a84b01",
  target: null,
  modelName: "model",
  build: { state: "ok", checks_passed: 0, checks_failed: 0 },
  bounds: { lo: [-10.7424135, -5.8596005, -2.9299126], hi: [10.7424135, 5.8596005, 2.9299126] },
  timeSpan: [0.0, 0.0],
  t: 0.0,
  focus: null,
  subsystems: [{ id: "assembly", name: "model" }],
  parts: [
    {
      id: "block",
      path: "block",
      name: "Block",
      subsystem: "assembly",
      group: "Parts",
      sku: "Parts/0",
      material: "aluminum-6061",
      densityKgM3: 2700.0,
      massG: 2.7,
      color: [0.3, 0.55, 0.85],
      lo: [-10.743414, -5.8606005, -2.9309125],
      hi: [10.743414, 5.8606005, 2.9309125],
      sizeMm: [21.484827, 11.719201, 5.859825],
      frames: [],
      placedOn: [],
      mpn: null,
      manufacturer: null,
      catalogName: null,
      supplierPart: null,
    },
  ],
  studies: [],
  declaredRequirements: [],
  checksMeta: { stopped: false, notChecked: [] },
  checksState: "ready",
  checks: [],
  massState: "ready",
  mass: {
    status: "done",
    parts: 1,
    weighed_parts: 1,
    total_g: 2.7,
    center_of_mass_mm: [-5.115907697472726e-16, -1.4921397450962038e-16, -9.94759830064157e-17],
  },
  camera: null,
  view: "iso",
  slice: null,
  ghosting: false,
  keepParts: [],
  partColors: {},
  overlays: [],
  selection: {
    part: "block",
    subsystem: "assembly",
    point: null,
    normal: null,
    material: "aluminum-6061",
    density_kg_m3: 2700.0,
    mass_g: 2.7,
  },
  catalog: [{ name: "model", path: "/test/model.ink" }],
  examples: [],
  loadMs: 43,
  boxes: 64,
  bundleRevision: 1,
  caseRevision: 0,
  refining: false,
  older: false,
  sceneForFile: true,
  mcpUrl: "http://127.0.0.1:0/mcp",
  showsFile: true,
} satisfies EngineStateDto;
const event = { type: "state", state } satisfies EngineEvent;
it("reads measured mass at each engine boundary and the actual build counters", () => {
  expect(event.state.build).toEqual({ state: "ok", checks_passed: 0, checks_failed: 0 });
  expect(modelMass(event.state.mass)).toEqual({ grams: 2.7, unweighed: 0 });
  expect(event.state.selection.mass_g).toBe(2.7);
  expect(event.state.parts[0]?.massG).toBe(2.7);
});
