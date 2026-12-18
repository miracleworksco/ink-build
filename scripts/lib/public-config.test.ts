// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise root env file precedence directly.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { loadRepoEnv } from "./public-config.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("loadRepoEnv", () => {
  it("applies process, root local, and root precedence in that order", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env"),
      "INK_WORKOS_AUTHKIT_DOMAIN=https://auth.root.test\nINK_WORKOS_CLIENT_ID=client_root\nT3CODE_RELAY_URL=https://root.example.test\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env.local"),
      "INK_WORKOS_AUTHKIT_DOMAIN=https://auth.local.test\nINK_WORKOS_CLIENT_ID=client_local\nT3CODE_RELAY_URL=https://local.example.test\n",
    );

    expect(loadRepoEnv({ baseEnv: {}, repoRoot })).toMatchObject({
      T3CODE_RELAY_URL: "https://local.example.test",
      VITE_INK_WORKOS_CLIENT_ID: "client_local",
    });
    expect(
      loadRepoEnv({
        baseEnv: {
          INK_WORKOS_AUTHKIT_DOMAIN: "https://auth.ci.test",
          INK_WORKOS_CLIENT_ID: "client_ci",
          T3CODE_RELAY_URL: "https://ci.example.test",
        },
        repoRoot,
      }),
    ).toMatchObject({
      INK_WORKOS_AUTHKIT_DOMAIN: "https://auth.ci.test",
      VITE_INK_WORKOS_AUTHKIT_DOMAIN: "https://auth.ci.test",
      EXPO_PUBLIC_INK_WORKOS_AUTHKIT_DOMAIN: "https://auth.ci.test",
      INK_WORKOS_CLIENT_ID: "client_ci",
      VITE_INK_WORKOS_CLIENT_ID: "client_ci",
      EXPO_PUBLIC_INK_WORKOS_CLIENT_ID: "client_ci",
      T3CODE_RELAY_URL: "https://ci.example.test",
      VITE_T3CODE_RELAY_URL: "https://ci.example.test",
    });
  });
});

function makeTemporaryDirectory() {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-public-config-"));
  temporaryDirectories.push(directory);
  return directory;
}
