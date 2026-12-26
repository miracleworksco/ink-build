// oxlint-disable effecttsgo/node-builtin-import -- Validate the fixed installation synchronously before createRequire loads any provider code.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodePath from "node:path";
import packageJson from "../../package.json" with { type: "json" };

export const CURSOR_SDK_VERSION = packageJson.dependencies["@cursor/sdk"];
export const CURSOR_INSTALL_MESSAGE =
  'To use Grok Build, install the Cursor SDK under its own terms on the server, then restart Ink Build. Run npm install --prefix "$HOME/.ink-build/cursor" --ignore-scripts --no-audit --no-fund @cursor/sdk@' +
  CURSOR_SDK_VERSION;

// A desktop server runs inside app.asar. Never search a project, NODE_PATH or a global
// npm installation for a provider that can run commands on the user's behalf.
export function cursorInstallation(
  url = import.meta.url,
  home = HostProcess.HomeDirectory.defaultValue(),
) {
  if (!/\.asar(?:\.unpacked)?\//.test(url)) return NodeModule.createRequire(url);
  const scope = NodePath.join(home, ".ink-build", "cursor", "node_modules", "@cursor");
  const platform = HostProcess.Platform.defaultValue();
  const helper = `sdk-${platform}-${HostProcess.Architecture.defaultValue()}`;
  try {
    for (const name of ["sdk", helper]) {
      const file = NodePath.join(scope, name, "package.json");
      const manifest = JSON.parse(NodeFS.readFileSync(file, "utf8"));
      if (manifest.name !== "@cursor/" + name || manifest.version !== CURSOR_SDK_VERSION) {
        return undefined;
      }
    }
    const bin = NodePath.join(scope, helper, "bin");
    const ext = platform === "win32" ? ".exe" : "";
    NodeFS.accessSync(NodePath.join(bin, "rg" + ext), NodeFS.constants.X_OK);
    if (platform === "linux") {
      NodeFS.accessSync(NodePath.join(bin, "cursorsandbox"), NodeFS.constants.X_OK);
    }
    const entry = NodePath.join(scope, "sdk", "package.json");
    const load = NodeModule.createRequire(entry);
    for (const name of ["@cursor/sdk", "@cursor/sdk/sqlite"]) {
      if (!load.resolve(name).startsWith(NodePath.dirname(entry) + NodePath.sep)) return undefined;
    }
    return load;
  } catch {
    return undefined;
  }
}
