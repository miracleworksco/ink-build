// Checkouts and older bundles have no command inventory, or just a partial tool list.
// Current bundles include the capabilities command itself in their complete inventory.
const legacyCommands =
  `bom bounds buy capabilities check components describe distance doctor draw drawing
effort engine eval flow help inspect interfere magnetics mass mcp mesh parts plugins print ray render
require share shop slice slicer solve spec std step topology verify`.split(/\s+/);

export function reservedInkCommands(builtins?: readonly string[]) {
  const commands = new Set<string>(Array.isArray(builtins) ? builtins : []);
  if (!commands.has("capabilities")) {
    for (const name of legacyCommands) commands.add(name);
  }
  // Compatibility commands and printer processes are callable but deliberately unlisted.
  for (const name of ["bench", "print-check", "print-bridge", "print-server"]) commands.add(name);
  return commands;
}

// A plugin may share a built-in's name but contribute other commands. Only legacy
// manifests without commands need the old filename/name heuristic.
export function isBuiltinPluginManifest(
  plugin: { name?: unknown; commands?: unknown } | null,
  filename: string,
  reserved: ReadonlySet<string>,
) {
  if (Array.isArray(plugin?.commands) && plugin.commands.length) {
    return plugin.commands.every((command) => reserved.has(command?.name));
  }
  return [filename, plugin?.name].some((value) => {
    if (typeof value !== "string") return false;
    const name = value
      .trim()
      .toLowerCase()
      .replace(/\.ink-plugin\.json$/, "")
      .replace(/^ink-/, "");
    return name === "drawings" || reserved.has(name);
  });
}
