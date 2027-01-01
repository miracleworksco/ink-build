export const standaloneHelp =
  'if [ "$1" = --help ]; then echo "ink-slicer fit <file> --machine --target --verify --json --material --intent --no-arcs --gcode --gcode-3mf"; exit 0; fi';
export const unifiedHelp = `#!/bin/sh
if [ "$1" = capabilities ]; then
echo '{"ok":true,"schema_version":1,"manifest_digest":"test","binary_version":"1","commands":["print"],"operations":[{"id":"print.fit","cli_path":["print","fit"],"available":true,"writes":false,"flags":["machine","target"]},{"id":"print.slice","cli_path":["print","slice"],"available":true,"writes":true,"flags":["machine","target","verify","json","material","intent","no-arcs","gcode","gcode-3mf"]}]}'
exit 0
fi
`;
