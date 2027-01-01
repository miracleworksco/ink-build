// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise the Node filesystem build boundary.

import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { generateThirdPartyLicenseManifest, mergeDesktopNotices } from "./third-party-licenses.js";

const tempDirectories: string[] = [];

async function writeJson(path: string, value: unknown): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
  await NodeFSP.writeFile(path, `${JSON.stringify(value)}\n`, "utf8");
}

async function createFixture(): Promise<{
  readonly appManifest: string;
  readonly configFile: string;
  readonly dependencyRoot: string;
  readonly root: string;
}> {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3code-licenses-"));
  tempDirectories.push(root);
  const appManifest = NodePath.join(root, "package.json");
  const dependencyRoot = NodePath.join(root, "node_modules", "demo-dependency");
  const configFile = NodePath.join(root, "third-party-licenses.config.json");

  await writeJson(appManifest, {
    name: "fixture-app",
    dependencies: { "demo-dependency": "1.2.3" },
  });
  await writeJson(NodePath.join(dependencyRoot, "package.json"), {
    name: "demo-dependency",
    version: "1.2.3",
    license: "MIT",
    main: "index.js",
    repository: "example/demo-dependency",
  });
  await NodeFSP.writeFile(NodePath.join(dependencyRoot, "index.js"), "export {};\n", "utf8");
  await NodeFSP.writeFile(
    NodePath.join(dependencyRoot, "LICENSE"),
    "Demo MIT license text\n",
    "utf8",
  );
  await NodeFSP.writeFile(NodePath.join(root, "asset-notice.txt"), "Asset notice text\n", "utf8");
  await writeJson(configFile, {
    customNotices: [
      {
        name: "demo-asset",
        license: "CC-BY-4.0",
        noticeFile: "asset-notice.txt",
        bundles: ["assets", "web"],
      },
    ],
    packageOverrides: [],
  });
  return { appManifest, configFile, dependencyRoot, root };
}

afterEach(async () => {
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) => NodeFSP.rm(directory, { force: true, recursive: true })),
  );
});

describe("third-party license generation", () => {
  it("keeps the web notice and adds a different installed desktop version once", async () => {
    const fixture = await createFixture();
    const file = NodePath.join(fixture.root, "apps/server/dist/client/third-party-licenses.json");
    await writeJson(
      file,
      await generateThirdPartyLicenseManifest({
        configFile: fixture.configFile,
        packageManifests: [{ bundle: "web", path: fixture.appManifest }],
      }),
    );
    await writeJson(NodePath.join(fixture.dependencyRoot, "package.json"), {
      name: "demo-dependency",
      version: "1.2.4",
      license: "MIT",
    });
    await mergeDesktopNotices(fixture.root, fixture.configFile);
    await mergeDesktopNotices(fixture.root, fixture.configFile);
    const manifest = JSON.parse(await NodeFSP.readFile(file, "utf8"));
    expect(manifest.entries).toMatchObject([
      { name: "demo-asset" },
      { name: "demo-dependency", version: "1.2.3", bundles: ["web"] },
      {
        name: "demo-dependency",
        version: "1.2.4",
        bundles: ["desktop"],
        noticeText: "Demo MIT license text",
      },
    ]);
  });

  it("merges both Windows installs into the server's client notices", async () => {
    const app = await createFixture();
    const server = await createFixture();
    const file = NodePath.join(server.root, "apps/server/dist/client/third-party-licenses.json");
    await writeJson(
      file,
      await generateThirdPartyLicenseManifest({
        configFile: app.configFile,
        packageManifests: [{ bundle: "web", path: app.appManifest }],
      }),
    );
    for (const [install, native] of [
      [app, "desktop-native"],
      [server, "server-native"],
    ] as const) {
      await writeJson(NodePath.join(install.dependencyRoot, "package.json"), {
        name: "demo-dependency",
        version: "1.2.3",
        license: "MIT",
        optionalDependencies: { [native]: "2.0.0" },
      });
      const root = NodePath.join(install.root, "node_modules", native);
      await writeJson(NodePath.join(root, "package.json"), {
        name: native,
        version: "2.0.0",
        license: "MIT",
      });
      await NodeFSP.writeFile(NodePath.join(root, "LICENSE"), native);
    }
    await mergeDesktopNotices(app.root, app.configFile, server.root);
    expect(JSON.parse(await NodeFSP.readFile(file, "utf8")).entries).toMatchObject([
      { name: "demo-asset" },
      { name: "demo-dependency", bundles: ["desktop", "server", "web"] },
      { name: "desktop-native", bundles: ["desktop"], noticeText: "desktop-native" },
      { name: "server-native", bundles: ["server"], noticeText: "server-native" },
    ]);
  });

  it("collects production packages and custom asset notices", async () => {
    const fixture = await createFixture();
    await NodeFSP.mkdir(NodePath.join(fixture.dependencyRoot, "dist"));
    await NodeFSP.writeFile(
      NodePath.join(fixture.dependencyRoot, "dist", "THIRD_PARTY_LICENSES"),
      "Bundled licenses",
    );
    await NodeFSP.writeFile(
      NodePath.join(fixture.dependencyRoot, "THIRD-PARTY.md"),
      "Bundled notices",
    );
    await NodeFSP.writeFile(
      NodePath.join(fixture.dependencyRoot, "thirdpartynotices.txt"),
      "Additional notices",
    );
    const manifest = await generateThirdPartyLicenseManifest({
      configFile: fixture.configFile,
      packageManifests: [{ bundle: "web", path: fixture.appManifest }],
    });

    expect(manifest).toEqual({
      schemaVersion: 1,
      entries: [
        {
          bundles: ["assets", "web"],
          kind: "custom",
          license: "CC-BY-4.0",
          name: "demo-asset",
          noticeText: "Asset notice text",
          sourceUrl: null,
          version: null,
        },
        {
          bundles: ["web"],
          kind: "package",
          license: "MIT",
          name: "demo-dependency",
          noticeText: [
            NodePath.join("dist", "THIRD_PARTY_LICENSES") + "\n\nBundled licenses",
            "LICENSE\n\nDemo MIT license text",
            "THIRD-PARTY.md\n\nBundled notices",
            "thirdpartynotices.txt\n\nAdditional notices",
          ].join("\n\n---\n\n"),
          sourceUrl: "https://github.com/example/demo-dependency",
          version: "1.2.3",
        },
      ],
    });
  });

  it("lists every package behind sibling symlinked bundled modules", async () => {
    const { dependencyRoot, root } = await createFixture();
    const otherRoot = NodePath.join(root, "node_modules", "other-dependency");
    await writeJson(NodePath.join(otherRoot, "package.json"), {
      name: "other-dependency",
      version: "2.0.0",
      license: "MIT",
    });
    await NodeFSP.writeFile(NodePath.join(otherRoot, "LICENSE"), "Other license\n", "utf8");
    await NodeFSP.writeFile(NodePath.join(otherRoot, "index.js"), "export {};\n", "utf8");
    const links = NodePath.join(root, "node_modules", ".links");
    await NodeFSP.mkdir(links);
    await NodeFSP.symlink(NodePath.join(dependencyRoot, "index.js"), NodePath.join(links, "a.js"));
    await NodeFSP.symlink(NodePath.join(otherRoot, "index.js"), NodePath.join(links, "b.js"));

    const manifest = await generateThirdPartyLicenseManifest({
      packageManifests: [],
      bundleName: "web",
      bundledModuleIds: [NodePath.join(links, "a.js"), NodePath.join(links, "b.js")],
    });

    expect(manifest.entries.map((entry) => entry.name)).toEqual([
      "demo-dependency",
      "other-dependency",
    ]);
  });

  it("fails when a production package has no distributable notice text", async () => {
    const fixture = await createFixture();
    await NodeFSP.rm(NodePath.join(fixture.dependencyRoot, "LICENSE"));

    await expect(
      generateThirdPartyLicenseManifest({
        configFile: fixture.configFile,
        packageManifests: [{ bundle: "web", path: fixture.appManifest }],
      }),
    ).rejects.toThrow("does not include a license or notice file");
  });
});
