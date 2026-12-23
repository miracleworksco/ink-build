import type { Plugin } from "vite-plus";

/**
 * T3 Code's Apple device models have no redistribution license (see sources.json beside them), so
 * no Ink Build output may contain them. Their imports resolve to an empty URL, which
 * deviceModels.ts reads as "no model" and the 3D view draws its generic phone. This also lets the
 * public source build without the files.
 */
const EMPTY = "\0ink:no-device-model";

export function withoutDeviceModelsPlugin(): Plugin {
  return {
    name: "ink:without-device-models",
    enforce: "pre",
    resolveId(source, importer) {
      const isModel = /(?:^|\/)models\/[^/]+\.glb(?:\?|$)/.test(source);
      return isModel && importer && /[/\\]components[/\\]device[/\\]/.test(importer) ? EMPTY : null;
    },
    load: (id) => (id === EMPTY ? 'export default "";' : null),
    // Catches a model that a future sync loads some other way.
    generateBundle(_options, bundle) {
      const model = Object.keys(bundle).find((name) => /(?:iphone|ipad)-[^/]*\.glb$/i.test(name));
      if (model) this.error(`${model} has no redistribution license and must not ship`);
    },
  };
}
