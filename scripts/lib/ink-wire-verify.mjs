// Packaging provenance and wire-decode proof for the vendored Ink viewport player.
// Reads the INKB/INKD/INKV versions the vendored player actually enforces, and runs its real
// `createViewport().load` and `parseInkvAsync` in Node on a WebGPU mock so wire drift fails fast.

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeZlib from "node:zlib";

const repoRoot = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);
const VENDORED_VIEWPORT_PATH = NodePath.join(repoRoot, "apps/web/src/ink/vendor/ink-viewport.js");

// The engine's wire contract, not the ink-engine crate's package semver.
export const ENGINE_PROTOCOL = Object.freeze({
  version: 1,
  state_schema: "ink-engine-state-v1",
  bundle_formats: Object.freeze(["INKB", "INKD", "INKV"]),
});

// Wire versions the engine actually emits (pinned independently of the vendored player under test).
const EXPECTED_WIRE_VERSIONS = Object.freeze({ inkb: 3, inkd: 2, inkv: 1 });

const SYNC_HEADER_RE =
  /^\/\* Synced from ink\/viewport\/web \(INKB v(\d+), INKD v(\d+), src ([0-9a-f]{12})\) via scripts\/sync-ink-viewport\.mjs \*\/$/m;

export function framedVersionsIn(js, magic) {
  const match = js.match(
    new RegExp(`\\b${magic}:\\s*\\{\\s*plain:\\s*(\\d+),\\s*gzipped:\\s*(\\d+)\\s*\\}`),
  );
  if (!match) throw new Error(`Vendored viewport has no ${magic} version constant`);
  return { plain: Number(match[1]), gzipped: Number(match[2]) };
}

/** The src hash and wire versions of the vendored player, read from its sync header and code. */
export function readViewportProvenance(viewportPath = VENDORED_VIEWPORT_PATH) {
  const js = NodeFS.readFileSync(viewportPath, "utf8");
  const header = js.slice(0, 512).match(SYNC_HEADER_RE);
  if (!header) {
    throw new Error(
      `${viewportPath} has no valid sync header with a src hash; re-run scripts/sync-ink-viewport.mjs`,
    );
  }
  const inkb = framedVersionsIn(js, "INKB");
  const inkd = framedVersionsIn(js, "INKD");
  const inkvMatch = js.match(
    /if \(\w+ !== (\d+)\) throw new Error\(`Unsupported INKV version \$\{\w+\}`\)/,
  );
  if (!inkvMatch) throw new Error("Vendored viewport has no INKV version check");
  const [, headerInkb, headerInkd, srcHash] = header;
  if (Number(headerInkb) !== inkb.gzipped || Number(headerInkd) !== inkd.gzipped) {
    throw new Error(
      `Vendored viewport header says INKB v${headerInkb}, INKD v${headerInkd}, but its code reads ` +
        `INKB v${inkb.gzipped}, INKD v${inkd.gzipped}`,
    );
  }
  return {
    src_hash: srcHash,
    bundle_versions: { inkb, inkd, inkv: Number(inkvMatch[1]) },
  };
}

/** `[magic | version | json_len | bin_len | gzip(json), padded to 16 | gzip(bin)]` (bundle.rs `framed`). */
function encodeFramed(magic, version, manifest, bin) {
  const json = NodeZlib.gzipSync(Buffer.from(JSON.stringify(manifest), "utf8"));
  const binGz = NodeZlib.gzipSync(Buffer.from(bin.buffer, bin.byteOffset, bin.byteLength));
  const binAt = (16 + json.length + 15) & ~15;
  const out = new Uint8Array(binAt + binGz.length);
  out.set(new TextEncoder().encode(magic), 0);
  const view = new DataView(out.buffer);
  view.setUint32(4, version, true);
  view.setUint32(8, json.length, true);
  view.setUint32(12, binGz.length, true);
  out.set(json, 16);
  out.set(binGz, binAt);
  return out.buffer;
}

const BODY = {
  n: [8, 8, 8, 0],
  anchor: [4, 4, 4, 0],
  lo: [0, 0, 0],
  unit: [1, 1, 1],
  root: 0,
  depth: 1,
  la: 255,
  empty: false,
  bounds_lo: [0, 0, 0],
  bounds_hi: [8, 8, 8],
};

function changingManifest(paths, geoBytes, offsetX) {
  return {
    name: "wire-check",
    lo: [0, 0, 0],
    hi: [8 + offsetX, 8, 8],
    cell: 0.01,
    clear_needs_formulas: false,
    bodies: [BODY],
    shown: [0],
    instances: paths.map((path, i) => ({
      path,
      body: 0,
      look: 0,
      clear: false,
      xf: [1, 0, 0, i * 10 + offsetX, 0, 1, 0, 0, 0, 0, 1, 0],
    })),
    looks: [[0.5, 0.5, 0.5, 0, 0.5, 0, 0, 0]],
    moving_parts: [],
    time_span: null,
    motion: null,
    geo_bytes: geoBytes,
  };
}

/** The base 64-byte scene geometry (ops table at word 4 naming one blob). */
function baseSceneGeo() {
  const geo = new Uint8Array(64);
  new DataView(geo.buffer).setUint32(16, 4, true);
  geo.set([254, 2, 2, 0, 0, 0, 0, 1], 20);
  return geo;
}

/** The 16-byte patch appended by the delta fixture (ops blob at byte 4). */
function patchSceneGeo() {
  const patch = new Uint8Array(16);
  patch.set([254, 1, 2, 0, 0, 0], 4);
  return patch;
}

/** A full scene of 16 geometry words, its ops table at word 4 naming one blob (bundle.rs `encode`). */
function sceneBundleFixture(version) {
  const geo = baseSceneGeo();
  const manifest = {
    ...changingManifest(["base/a", "base/b"], geo.byteLength, 0),
    meta_aidx: 4,
    meta_ops: 4,
    prg_len: 12,
    tree_at: 12,
    surf_at: 14,
    moment_at: 12,
    moment_words: 0,
    grids_at: 12,
    fence_at: 12,
    has_moving: false,
    marched: 0,
    interp: null,
    compiled_groups: [],
    hybrid: null,
    compiled_empty: null,
    compiled_paint: null,
    geo_offset: 0,
  };
  return encodeFramed("INKB", version, manifest, geo);
}

/** A delta appending 4 words, adding a part and moving the others (`encode_delta`). */
function sceneDeltaFixture(version, { baseRevision = 1, revision = 2, baseGeoBytes = 64 } = {}) {
  const patch = patchSceneGeo();
  const manifest = {
    ...changingManifest(["base/a", "base/b", "delta/c"], baseGeoBytes + patch.byteLength, 5),
    base_revision: baseRevision,
    revision,
    geo_mode: "append",
    base_geo_words: baseGeoBytes / 4,
    patch_geo_offset: 0,
    patch_geo_bytes: patch.byteLength,
    // Byte offsets from `meta_ops * 4` = 16: the patch's blob sits at byte `baseGeoBytes + 4`.
    patch_ops_offsets: [baseGeoBytes + 4 - 16],
  };
  return encodeFramed("INKD", version, manifest, patch);
}

const OVERLAY_VALUES = [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75];

/** An INKV overlay matching Rust `InkvHeader` (`inkv.rs`): 2x2x2 scalar volume, polyline, witness. */
function overlayFixture(version) {
  const floats = new Float32Array([...OVERLAY_VALUES, 0, 0, 0, 1, 2, 3]);
  const manifest = {
    id: "wire-check-thermal",
    title: "Wire check thermal",
    visible: true,
    scalar: {
      units: "degC",
      min: 0,
      max: 1.75,
      center: null,
      colormap: "inferno",
      opacity: 1,
      volume: {
        origin_mm: [0, 0, 0],
        step_mm: [1, 1, 1],
        dims: [2, 2, 2],
        float_offset: 0,
        float_len: OVERLAY_VALUES.length,
      },
      part_values: {},
      part_filter: [],
      fluid: false,
    },
    vectors: [],
    polylines: [
      {
        points_offset: OVERLAY_VALUES.length,
        point_count: 2,
        values_offset: 0,
        value_count: 0,
        colormap: "viridis",
        min: 0,
        max: 1,
        color: [0.106, 0.478, 0.62],
        radius_mm: 0.4,
        directed: false,
        animated: false,
      },
    ],
    witnesses: [
      {
        id: "w1",
        label: "Hot spot",
        detail: "",
        severity: "warning",
        geometry: { kind: "point", at_mm: [1, 1, 1] },
        radius_mm: 0.5,
        parts: ["base/a"],
        camera_focus: null,
      },
    ],
  };
  return encodeFramed("INKV", version, manifest, new Uint8Array(floats.buffer));
}

function inertGpuObject(fields = {}) {
  const methods = new Map();
  return new Proxy(fields, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === "then" || typeof key === "symbol") return undefined;
      if (!methods.has(key)) methods.set(key, () => inertGpuObject());
      return methods.get(key);
    },
  });
}

function mockTexture(descriptor) {
  const size = descriptor.size;
  const [width, height, depthOrArrayLayers] = Array.isArray(size)
    ? [size[0], size[1] ?? 1, size[2] ?? 1]
    : [size.width, size.height ?? 1, size.depthOrArrayLayers ?? 1];
  return inertGpuObject({
    width,
    height,
    depthOrArrayLayers,
    format: descriptor.format,
    mipLevelCount: descriptor.mipLevelCount ?? 1,
    usage: descriptor.usage,
    label: descriptor.label ?? "",
    destroy() {},
  });
}

function mockDevice() {
  const pipeline = () => inertGpuObject({ getBindGroupLayout: () => inertGpuObject() });
  const limits = new Proxy(
    { maxBufferSize: 2 ** 31, maxStorageBufferBindingSize: 2 ** 30 },
    { get: (target, key) => (key in target ? target[key] : 65_536) },
  );
  return inertGpuObject({
    limits,
    features: new Set(),
    lost: new Promise(() => {}),
    addEventListener() {},
    // Each buffer holds what it is given: the scene's geometry is on the GPU alone, and read back from there.
    createBuffer: (d) => {
      const bytes = new Uint8Array(d.size);
      return inertGpuObject({
        size: d.size,
        usage: d.usage,
        label: d.label ?? "",
        bytes,
        mapState: "unmapped",
        mapAsync: async () => {},
        getMappedRange: (at = 0, size = d.size - at) => bytes.buffer.slice(at, at + size),
        unmap() {},
        destroy() {},
      });
    },
    createCommandEncoder: () =>
      inertGpuObject({
        copyBufferToBuffer: (from, at, to, toAt, size) =>
          to.bytes.set(from.bytes.subarray(at, at + size), toAt),
      }),
    createTexture: mockTexture,
    createShaderModule: () =>
      inertGpuObject({ getCompilationInfo: async () => ({ messages: [] }) }),
    createComputePipeline: pipeline,
    createRenderPipeline: pipeline,
    createComputePipelineAsync: async () => pipeline(),
    createRenderPipelineAsync: async () => pipeline(),
    popErrorScope: async () => null,
    queue: inertGpuObject({
      writeBuffer: (buffer, at, data) =>
        buffer.bytes.set(
          ArrayBuffer.isView(data)
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : new Uint8Array(data),
          at,
        ),
      writeTexture() {},
      submit() {},
      onSubmittedWorkDone: async () => {},
    }),
  });
}

const GPU_GLOBALS = {
  GPUBufferUsage: {
    MAP_READ: 1,
    MAP_WRITE: 2,
    COPY_SRC: 4,
    COPY_DST: 8,
    INDEX: 16,
    VERTEX: 32,
    UNIFORM: 64,
    STORAGE: 128,
    INDIRECT: 256,
    QUERY_RESOLVE: 512,
  },
  GPUTextureUsage: {
    COPY_SRC: 1,
    COPY_DST: 2,
    TEXTURE_BINDING: 4,
    STORAGE_BINDING: 8,
    RENDER_ATTACHMENT: 16,
  },
  GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
  GPUMapMode: { READ: 1, WRITE: 2 },
};

/** Installs browser globals the player touches, returning a function that restores the originals. */
function installHeadlessWebGpu() {
  const noop = () => {};
  const device = mockDevice();
  const overrides = {
    ...GPU_GLOBALS,
    navigator: {
      gpu: {
        requestAdapter: async () => ({
          limits: device.limits,
          features: new Set(),
          requestDevice: async () => device,
        }),
        getPreferredCanvasFormat: () => "bgra8unorm",
      },
    },
    window: {
      devicePixelRatio: 1,
      innerWidth: 64,
      innerHeight: 64,
      addEventListener: noop,
      removeEventListener: noop,
    },
    // The render loop never runs: the check is decode and scene state, not pixels.
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: noop,
  };
  const installed = [];
  const restore = () => {
    for (let i = installed.length - 1; i >= 0; i -= 1) {
      const [key, descriptor] = installed[i];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  };
  try {
    for (const [key, value] of Object.entries(overrides)) {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
      installed.push([key, descriptor]);
    }
  } catch (err) {
    restore();
    throw err;
  }
  return restore;
}

function mockCanvas() {
  const noop = () => {};
  return {
    width: 0,
    height: 0,
    parentElement: null,
    classList: { add: noop, remove: noop },
    addEventListener: noop,
    removeEventListener: noop,
    setPointerCapture: noop,
    getBoundingClientRect: () => ({ width: 64, height: 64, left: 0, top: 0 }),
    getContext: (kind) =>
      kind === "webgpu"
        ? inertGpuObject({
            configure() {},
            unconfigure() {},
            getCurrentTexture: () =>
              mockTexture({ size: [64, 64], format: "bgra8unorm", label: "canvas" }),
          })
        : null,
  };
}

function expectEqual(label, actual, expected) {
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== e) throw new Error(`Wire decode check: ${label} was ${a}, expected ${e}`);
}

const EMBEDDED_SYNC_HASH_RE =
  /Synced from ink\/viewport\/web \(INKB v(\d+), INKD v(\d+), src ([0-9a-f]{12})\) via scripts\/sync-ink-viewport\.mjs/;

/**
 * Verifies that `serverDistDir` contains a regular (non-symlink) bundled web client
 * (`client/index.html` and `client/assets/*.js`) matching the verified checkout viewport's
 * INKB/INKD/INKV wire checks. When `requireSrcHash` is true (source dist before `.map` stripping),
 * also verifies the asset or its sibling `.js.map` records the exact `provenance.src_hash`.
 */
export function verifyDistClientViewport(
  serverDistDir,
  provenance,
  { requireSrcHash = true } = {},
) {
  const isRegularDir = (p) =>
    NodeFS.lstatSync(p, { throwIfNoEntry: false })?.isDirectory() === true;
  const isRegularFile = (p) => NodeFS.lstatSync(p, { throwIfNoEntry: false })?.isFile() === true;

  const clientDir = NodePath.join(serverDistDir, "client");
  if (!isRegularDir(clientDir)) {
    throw new Error(
      `Server dist ${serverDistDir} has no regular client/ directory (missing or symlinked)`,
    );
  }
  if (!isRegularFile(NodePath.join(clientDir, "index.html"))) {
    throw new Error(
      `Server dist ${serverDistDir} has no bundled web client (missing regular client/index.html)`,
    );
  }
  const assetsDir = NodePath.join(clientDir, "assets");
  if (!isRegularDir(assetsDir)) {
    throw new Error(
      `Server dist ${serverDistDir} has no regular client/assets/ directory (missing or symlinked)`,
    );
  }
  const { inkb, inkd, inkv } = provenance.bundle_versions;
  const anyViewportMarkerRe =
    /\b(?:INKB|INKD):\s*\{\s*plain:\s*\d+|\bUnsupported INKV version \$\{\w+\}/;
  const inkbRe = new RegExp(
    `\\bINKB:\\s*\\{\\s*plain:\\s*${inkb.plain},\\s*gzipped:\\s*${inkb.gzipped}\\s*\\}`,
  );
  const inkdRe = new RegExp(
    `\\bINKD:\\s*\\{\\s*plain:\\s*${inkd.plain},\\s*gzipped:\\s*${inkd.gzipped}\\s*\\}`,
  );
  const inkvCheckRe = new RegExp(
    `if\\s*\\(\\w+\\s*!==\\s*${inkv}\\)\\s*throw (?:new )?Error\\(\`Unsupported INKV version \\$\\{\\w+\\}\`\\)`,
  );

  // Walk recursively across client/ (matching copyDistWithoutMaps) so nested bundles cannot hide.
  const jsFiles = [];
  const walkClient = (dir) => {
    for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
      const child = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "target" || entry.name === "node_modules" || entry.name === ".git") {
          continue;
        }
        walkClient(child);
      } else if (entry.isFile() && (entry.name.endsWith(".js") || entry.name.endsWith(".mjs"))) {
        if (isRegularFile(child)) jsFiles.push(child);
      }
    }
  };
  walkClient(clientDir);

  const viewportAssets = [];
  for (const assetPath of jsFiles.sort()) {
    const relName = NodePath.relative(clientDir, assetPath).split(NodePath.sep).join("/");
    const text = NodeFS.readFileSync(assetPath, "utf8");
    const syncInAsset = text.match(EMBEDDED_SYNC_HASH_RE);
    const mapPath = `${assetPath}.map`;
    const syncInMap =
      !syncInAsset && requireSrcHash && isRegularFile(mapPath)
        ? NodeFS.readFileSync(mapPath, "utf8").match(EMBEDDED_SYNC_HASH_RE)
        : null;
    if (anyViewportMarkerRe.test(text) || syncInAsset || syncInMap) {
      viewportAssets.push({
        name: relName,
        matchesWire: inkbRe.test(text) && inkdRe.test(text) && inkvCheckRe.test(text),
        syncMatch: syncInAsset ?? syncInMap,
      });
    }
  }
  if (viewportAssets.length === 0) {
    throw new Error(
      `Server dist ${serverDistDir} client/assets has no JS bundle matching verified viewport ` +
        `versions (INKB v${inkb.gzipped}, INKD v${inkd.gzipped}, INKV v${inkv})`,
    );
  }
  if (viewportAssets.length > 1) {
    throw new Error(
      `Server dist ${serverDistDir} client/assets has ambiguous viewport bundles: ` +
        viewportAssets.map((a) => a.name).join(", "),
    );
  }
  const [asset] = viewportAssets;
  if (!asset.matchesWire) {
    throw new Error(
      `Server dist ${serverDistDir} client/assets/${asset.name} does not match verified viewport ` +
        `versions (INKB v${inkb.gzipped}, INKD v${inkd.gzipped}, INKV v${inkv})`,
    );
  }

  if (requireSrcHash) {
    if (!asset.syncMatch) {
      throw new Error(
        `Server dist ${serverDistDir} cannot prove viewport src ${provenance.src_hash} ` +
          `(no sync header in ${asset.name} or its .map)`,
      );
    }
    const [, assetInkb, assetInkd, assetSrcHash] = asset.syncMatch;
    if (
      assetSrcHash !== provenance.src_hash ||
      Number(assetInkb) !== inkb.gzipped ||
      Number(assetInkd) !== inkd.gzipped
    ) {
      throw new Error(
        `Server dist ${serverDistDir} embeds viewport src ${assetSrcHash} ` +
          `(INKB v${assetInkb}, INKD v${assetInkd}), expected src ${provenance.src_hash} ` +
          `(INKB v${inkb.gzipped}, INKD v${inkd.gzipped})`,
      );
    }
  }
}

/**
 * Loads a full INKB scene and an INKD delta into the vendored player's real `createViewport`,
 * and decodes an INKV overlay with its real `parseInkvAsync`. Throws on any decode or drift.
 * Defaults to the pinned engine wire versions (`EXPECTED_WIRE_VERSIONS`), never the player's own
 * constants, so bumping the player alone fails verification.
 */
export async function verifyInkWireDecode({
  viewportPath = VENDORED_VIEWPORT_PATH,
  encodeVersions = {},
} = {}) {
  const provenance = readViewportProvenance(viewportPath);
  const { inkb, inkd, inkv } = {
    ...EXPECTED_WIRE_VERSIONS,
    ...encodeVersions,
  };
  const { createViewport, parseInkvAsync } = await import(NodeURL.pathToFileURL(viewportPath).href);

  const restore = installHeadlessWebGpu();
  const errors = [];
  let viewport = null;
  try {
    viewport = await createViewport(mockCanvas(), {
      keyboard: false,
      onError: (message) => errors.push(message),
    });
    await viewport.load(sceneBundleFixture(inkb), { revision: 1 });
    expectEqual("INKB revision", viewport.bundleRevision, 1);
    expectEqual("INKB instances", viewport.player.getInstancePaths(), ["base/a", "base/b"]);

    await viewport.load(sceneDeltaFixture(inkd), { revision: 2 });
    expectEqual("INKD revision", viewport.bundleRevision, 2);
    expectEqual("INKD instances", viewport.player.getInstancePaths(), [
      "base/a",
      "base/b",
      "delta/c",
    ]);
    const loaded = await viewport.player.readLoadedBundle();
    const shown = loaded?.bundle.manifest;
    expectEqual("INKD geometry bytes", shown?.geo_bytes, 80);
    const mergedGeo = loaded
      ? Array.from(
          new Uint8Array(
            loaded.bundle.buffer,
            loaded.bundle.binOffset + (shown?.geo_offset ?? 0),
            shown?.geo_bytes ?? 0,
          ),
        )
      : [];
    // As the GPU holds it: each blob in 64 registers (ops_reg64.ts), its step into register 0 first, then what is made of it.
    const [base, patch] = [baseSceneGeo(), patchSceneGeo()];
    base.set([253, 2, 0, 0, 0, 3 << 6, 0, 0], 20);
    patch.set([253, 1, 0, 0, 0, 0], 4);
    expectEqual("INKD merged geometry", mergedGeo, [...base, ...patch]);
    expectEqual(
      "INKD transforms",
      shown?.instances.map((instance) => instance.xf[3]),
      [5, 15, 25],
    );

    // Wrong base revision (with matching 80-byte geometry length so only base_revision rejects it).
    let wrongBaseRejected = false;
    try {
      await viewport.load(
        sceneDeltaFixture(inkd, { baseRevision: 99, revision: 3, baseGeoBytes: 80 }),
        { revision: 3 },
      );
    } catch {
      wrongBaseRejected = true;
    }
    expectEqual("INKD wrong-base rejected", wrongBaseRejected, true);
    expectEqual("INKD revision after wrong-base", viewport.bundleRevision, 2);

    if (errors.length > 0)
      throw new Error(`Wire decode check: player errors: ${errors.join("; ")}`);
  } finally {
    try {
      viewport?.destroy();
    } finally {
      restore();
    }
  }

  const overlay = await parseInkvAsync(overlayFixture(inkv));
  expectEqual("INKV id", overlay.id, "wire-check-thermal");
  expectEqual("INKV title", overlay.title, "Wire check thermal");
  expectEqual("INKV scalar units", overlay.scalar?.units, "degC");
  expectEqual("INKV scalar dims", overlay.scalar?.volume?.dims, [2, 2, 2]);
  expectEqual(
    "INKV scalar values",
    Array.from(overlay.scalar?.volume?.values ?? []),
    OVERLAY_VALUES,
  );
  expectEqual("INKV polyline", overlay.polylines[0]?.points_mm, [
    [0, 0, 0],
    [1, 2, 3],
  ]);
  expectEqual(
    "INKV witnesses",
    overlay.witnesses.map((w) => [w.id, w.severity, w.parts]),
    [["w1", "warning", ["base/a"]]],
  );

  return provenance;
}
