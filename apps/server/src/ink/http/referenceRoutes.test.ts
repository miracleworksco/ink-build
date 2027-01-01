// oxlint-disable effecttsgo/node-builtin-import -- Builds temp project folders with reference files on disk.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { createTempDirTracker, ownerSession, writeTestFile as write } from "../testHelpers.ts";
import { handleReferenceFile, handleReferenceList } from "./referenceRoutes.ts";
import type { InkHttpDeps } from "./shared.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-ref-http-");
afterEach(cleanup);

function trySymlink(target: string, link: string): boolean {
  try {
    NodeFS.symlinkSync(target, link);
    return true;
  } catch {
    return false;
  }
}

const authedDeps = (authenticated: boolean): Pick<InkHttpDeps, "auth"> => ({
  auth: {
    getSessionState: () => Effect.succeed(authenticated ? ownerSession : { authenticated }),
  } as unknown as InkHttpDeps["auth"],
});

const mkRequest = (url: string) =>
  HttpServerRequest.fromWeb(new Request(`http://localhost${url}`, { method: "GET" }));

const readJson = (response: HttpServerResponse.HttpServerResponse) =>
  Effect.promise(() => HttpServerResponse.toWeb(response).json() as Promise<unknown>);

const readBytes = (response: HttpServerResponse.HttpServerResponse) =>
  Effect.promise(() =>
    HttpServerResponse.toWeb(response)
      .arrayBuffer()
      .then((buf) => new Uint8Array(buf)),
  );

describe("GET /api/ink/reference", () => {
  it.effect("returns an empty list for a project with no reference folder", () =>
    Effect.gen(function* () {
      const proj = makeTempDir();
      write(proj, "demo.ink");
      const response = yield* handleReferenceList(
        authedDeps(true),
        mkRequest(`/api/ink/reference?root=${encodeURIComponent(proj)}`),
      );
      expect(response.status).toBe(200);
      expect(yield* readJson(response)).toEqual({ files: [] });
    }),
  );

  it.effect("lists viewable files and skips metadata / dotfiles", () =>
    Effect.gen(function* () {
      const proj = makeTempDir();
      write(proj, "reference/sheet-2.png", "PNG");
      write(proj, "reference/sheet-10.png", "PNG");
      write(proj, "reference/notes.pdf", "%PDF");
      write(proj, "reference/metadata.json", "{}");
      write(proj, "reference/SHA256SUMS", "x");
      write(proj, "reference/.hidden.png", "PNG");
      const response = yield* handleReferenceList(
        authedDeps(true),
        mkRequest(`/api/ink/reference?root=${encodeURIComponent(proj)}`),
      );
      const body = (yield* readJson(response)) as { files: Array<{ relPath: string }> };
      expect(body.files.map((file) => file.relPath)).toEqual([
        "reference/sheet-2.png",
        "reference/sheet-10.png",
        "reference/notes.pdf",
      ]);
    }),
  );

  it.effect("rejects an unauthenticated request", () =>
    Effect.gen(function* () {
      const proj = makeTempDir();
      const response = yield* handleReferenceList(
        authedDeps(false),
        mkRequest(`/api/ink/reference?root=${encodeURIComponent(proj)}`),
      );
      expect(response.status).toBe(401);
    }),
  );

  it.effect("rejects a relative root", () =>
    Effect.gen(function* () {
      const response = yield* handleReferenceList(
        authedDeps(true),
        mkRequest(`/api/ink/reference?root=relative/path`),
      );
      expect(response.status).toBe(400);
    }),
  );

  it.effect("ignores a symlinked reference/ directory or escaping file symlink when listing", () =>
    Effect.gen(function* () {
      const proj = makeTempDir();
      const outside = makeTempDir();
      const secret = write(outside, "secret.png", "SHHH");
      const refLink = NodePath.join(proj, "reference");
      if (!trySymlink(outside, refLink)) return;
      const listRes = yield* handleReferenceList(
        authedDeps(true),
        mkRequest(`/api/ink/reference?root=${encodeURIComponent(proj)}`),
      );
      expect(listRes.status).toBe(200);
      expect(yield* readJson(listRes)).toEqual({ files: [] });

      // Also verify an escaping file symlink inside a real tdp/ folder is omitted from listings.
      write(proj, "tdp/local.png", "OK");
      const fileLink = NodePath.join(proj, "tdp", "escape.png");
      if (!trySymlink(secret, fileLink)) return;
      const listRes2 = yield* handleReferenceList(
        authedDeps(true),
        mkRequest(`/api/ink/reference?root=${encodeURIComponent(proj)}`),
      );
      expect(listRes2.status).toBe(200);
      const body = (yield* readJson(listRes2)) as { files: Array<{ relPath: string }> };
      expect(body.files.map((f) => f.relPath)).toEqual(["tdp/local.png"]);
    }),
  );

  it.effect("returns an empty list for a non-existent root (no leak of existence)", () =>
    Effect.gen(function* () {
      const response = yield* handleReferenceList(
        authedDeps(true),
        mkRequest(`/api/ink/reference?root=${encodeURIComponent("/nope/does-not-exist-ink-ref")}`),
      );
      expect(response.status).toBe(200);
      expect(yield* readJson(response)).toEqual({ files: [] });
    }),
  );
});

describe("GET /api/ink/reference/file", () => {
  it.effect("streams a PNG with the right content type", () =>
    Effect.gen(function* () {
      const proj = makeTempDir();
      write(proj, "reference/sheet.png", "PNGDATA");
      const response = yield* handleReferenceFile(
        authedDeps(true),
        mkRequest(
          `/api/ink/reference/file?root=${encodeURIComponent(proj)}&path=${encodeURIComponent(
            "reference/sheet.png",
          )}`,
        ),
      );
      expect(response.status).toBe(200);
      const headers = response.headers;
      expect(headers["content-type"]).toContain("image/png");
      expect(headers["content-disposition"]).toContain('inline; filename="sheet.png"');
      expect(headers["cache-control"]).toBe("no-store");
      expect(headers["x-content-type-options"]).toBe("nosniff");
      const body = yield* readBytes(response);
      expect(new TextDecoder().decode(body)).toBe("PNGDATA");
    }),
  );

  it.effect("serves a PDF inline with application/pdf", () =>
    Effect.gen(function* () {
      const proj = makeTempDir();
      write(proj, "tdp/doc.pdf", "%PDF");
      const response = yield* handleReferenceFile(
        authedDeps(true),
        mkRequest(
          `/api/ink/reference/file?root=${encodeURIComponent(proj)}&path=${encodeURIComponent(
            "tdp/doc.pdf",
          )}`,
        ),
      );
      expect(response.status).toBe(200);
      expect(response.headers["content-type"]).toContain("application/pdf");
      expect(response.headers["content-disposition"]).toContain("inline");
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
    }),
  );

  it.effect("serves a file whose name is not Latin-1 with a header Node can send", () =>
    Effect.gen(function* () {
      const proj = makeTempDir();
      write(proj, "reference/图纸 (rev\u00e9).pdf", "%PDF");
      const response = yield* handleReferenceFile(
        authedDeps(true),
        mkRequest(
          `/api/ink/reference/file?root=${encodeURIComponent(proj)}&path=${encodeURIComponent(
            "reference/图纸 (rev\u00e9).pdf",
          )}`,
        ),
      );
      expect(response.status).toBe(200);
      const disposition = String(response.headers["content-disposition"]);
      // Node refuses to write a header with characters outside Latin-1, answering 500.
      expect(() => NodeHttp.validateHeaderValue("content-disposition", disposition)).not.toThrow();
      expect(disposition).toBe(
        "inline; filename=\"__ (rev_).pdf\"; filename*=UTF-8''%E5%9B%BE%E7%BA%B8%20%28rev%C3%A9%29.pdf",
      );
    }),
  );

  it.effect("sandboxes SVGs so planted scripts never run as the app origin", () =>
    Effect.gen(function* () {
      const proj = makeTempDir();
      write(proj, "reference/logo.svg", "<svg />");
      const response = yield* handleReferenceFile(
        authedDeps(true),
        mkRequest(
          `/api/ink/reference/file?root=${encodeURIComponent(proj)}&path=${encodeURIComponent(
            "reference/logo.svg",
          )}`,
        ),
      );
      expect(response.status).toBe(200);
      expect(response.headers["content-security-policy"]).toContain("sandbox");
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
    }),
  );

  it.effect("rejects ../ traversal", () =>
    Effect.gen(function* () {
      const proj = makeTempDir();
      write(proj, "reference/ok.png", "PNG");
      write(NodePath.dirname(proj), "secret.png", "PNG");
      const response = yield* handleReferenceFile(
        authedDeps(true),
        mkRequest(
          `/api/ink/reference/file?root=${encodeURIComponent(proj)}&path=${encodeURIComponent(
            "reference/../../secret.png",
          )}`,
        ),
      );
      expect(response.status).toBe(404);
    }),
  );

  it.effect("rejects a path outside the reference/ folder (sibling at project root)", () =>
    Effect.gen(function* () {
      const proj = makeTempDir();
      write(proj, "secrets.pdf", "%PDF");
      const response = yield* handleReferenceFile(
        authedDeps(true),
        mkRequest(
          `/api/ink/reference/file?root=${encodeURIComponent(proj)}&path=${encodeURIComponent(
            "secrets.pdf",
          )}`,
        ),
      );
      expect(response.status).toBe(404);
    }),
  );

  it.effect("rejects a symlink that escapes the reference/ folder", () =>
    Effect.gen(function* () {
      const proj = makeTempDir();
      const outside = makeTempDir();
      const secret = write(outside, "secret.png", "SHHH");
      write(proj, "reference/.keep", "");
      const link = NodePath.join(proj, "reference", "sneaky.png");
      if (!trySymlink(secret, link)) return;
      const response = yield* handleReferenceFile(
        authedDeps(true),
        mkRequest(
          `/api/ink/reference/file?root=${encodeURIComponent(proj)}&path=${encodeURIComponent(
            "reference/sneaky.png",
          )}`,
        ),
      );
      expect(response.status).toBe(404);
    }),
  );

  it.effect("rejects an absolute path", () =>
    Effect.gen(function* () {
      const proj = makeTempDir();
      write(proj, "reference/ok.png", "PNG");
      const response = yield* handleReferenceFile(
        authedDeps(true),
        mkRequest(
          `/api/ink/reference/file?root=${encodeURIComponent(proj)}&path=${encodeURIComponent(
            NodePath.join(proj, "reference", "ok.png"),
          )}`,
        ),
      );
      expect(response.status).toBe(404);
    }),
  );

  it.effect("rejects a non-viewable extension", () =>
    Effect.gen(function* () {
      const proj = makeTempDir();
      write(proj, "reference/metadata.json", "{}");
      const response = yield* handleReferenceFile(
        authedDeps(true),
        mkRequest(
          `/api/ink/reference/file?root=${encodeURIComponent(proj)}&path=${encodeURIComponent(
            "reference/metadata.json",
          )}`,
        ),
      );
      expect(response.status).toBe(404);
    }),
  );

  it.effect("rejects a symlinked reference/ directory that points outside the project root", () =>
    Effect.gen(function* () {
      const proj = makeTempDir();
      const outside = makeTempDir();
      write(outside, "secret.pdf", "%PDF-secret");
      const refLink = NodePath.join(proj, "reference");
      if (!trySymlink(outside, refLink)) return;
      const response = yield* handleReferenceFile(
        authedDeps(true),
        mkRequest(
          `/api/ink/reference/file?root=${encodeURIComponent(proj)}&path=${encodeURIComponent(
            "reference/secret.pdf",
          )}`,
        ),
      );
      expect(response.status).toBe(404);
    }),
  );

  it.effect("rejects Windows drive-relative paths and unreadable reference files cleanly", () =>
    Effect.gen(function* () {
      const proj = makeTempDir();
      const target = write(proj, "reference/locked.png", "PNG");
      const driveRes = yield* handleReferenceFile(
        authedDeps(true),
        mkRequest(
          `/api/ink/reference/file?root=${encodeURIComponent(proj)}&path=${encodeURIComponent(
            "C:reference/locked.png",
          )}`,
        ),
      );
      expect(driveRes.status).toBe(404);

      if (HostProcess.Platform.defaultValue() !== "win32" && process.getuid?.() !== 0) {
        NodeFS.chmodSync(target, 0o000);
        try {
          const lockedRes = yield* handleReferenceFile(
            authedDeps(true),
            mkRequest(
              `/api/ink/reference/file?root=${encodeURIComponent(proj)}&path=${encodeURIComponent(
                "reference/locked.png",
              )}`,
            ),
          );
          expect(lockedRes.status).toBe(404);
        } finally {
          NodeFS.chmodSync(target, 0o600);
        }
      }
    }),
  );

  it.effect("rejects an unauthenticated request", () =>
    Effect.gen(function* () {
      const proj = makeTempDir();
      write(proj, "reference/ok.png", "PNG");
      const response = yield* handleReferenceFile(
        authedDeps(false),
        mkRequest(
          `/api/ink/reference/file?root=${encodeURIComponent(proj)}&path=${encodeURIComponent(
            "reference/ok.png",
          )}`,
        ),
      );
      expect(response.status).toBe(401);
    }),
  );
});
