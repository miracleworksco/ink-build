import { AUTHKIT_SESSION_STORAGE_KEY } from "@t3tools/client-runtime/relay";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../index.css";
import { connectConfig, signedInAccount } from "../../../test/inkAccount";
import { render, stubGlobal } from "../../../test/render";

const account = await vi.hoisted(async () =>
  (await import("../../../test/inkAccount")).loadTestInkAccount(),
);

import { ToastProvider } from "../../components/ui/toast";
import type { InkFolderRequest } from "../useInkProjectsHome";
import { askToOpenInkProject, openInkProjectLink } from "./inkOpenProject";
import { InkOpenProjectDialog } from "./InkOpenProjectDialog";
import { InkPublishDialog } from "./InkPublishDialog";

type Json = Record<string, unknown>;

const PROJECT = {
  id: "7",
  owner: "charlie",
  name: "gantry",
  title: "Desk gantry",
  license: "CERN-OHL-P-2.0",
  visibility: "public",
  revision: 4,
  url: "https://inkbuild.com/charlie/gantry",
  latest: 2,
  mine: true,
};
const PREVIEW = {
  me: { username: "charlie", canPublish: true, privateProjects: { used: 0, limit: 0 } },
  host: "inkbuild.com",
  name: "gantry",
  title: "Desk gantry",
  description: "Moves a camera over a desk.",
  files: [
    { path: "README.md", bytes: 1_240 },
    { path: "gantry.ink", bytes: 8_412 },
    { path: "lib/carriage.ink", bytes: 3_090 },
  ],
  leftOut: [
    { path: ".env", reason: "hidden" },
    { path: "AGENTS.md", reason: "agent" },
    { path: "docs/photo.jpg", reason: "not-text" },
    { path: "renders/", reason: "ignored" },
  ],
  digest: "d1",
  imports: [] as unknown[],
  models: ["gantry.ink"],
  file: "gantry.ink",
  origin: null as Json | null,
  project: null as Json | null,
};
const ORIGIN = { owner: "charlie", project: "gantry", release: 2, revision: 4 };
const published = (n: number, project: Json = PROJECT) => ({
  status: 200,
  body: { project, release: { n }, created: true, remembered: true },
});

/** Ink Build's server: each path answers its list in turn, then keeps giving the last answer. */
function serve(answers: Record<string, Array<{ status: number; body: Json }>>) {
  const sent: Array<{ path: string; body: Json | null }> = [];
  const network = globalThis.fetch.bind(globalThis);
  const stub = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input),
      location.href,
    );
    const path = `${init?.method ?? "GET"} ${pathname.replace("/api/ink/", "")}`;
    if (path === "GET cloud/sync") return Response.json({ managed: false, configured: false });
    const list = answers[path];
    if (!list) return pathname.startsWith("/api/ink/") ? Response.json({}) : network(input, init);
    sent.push({ path, body: init?.body ? (JSON.parse(String(init.body)) as Json) : null });
    const { status, body } = list.length > 1 ? list.shift()! : list[0]!;
    return Response.json(body, { status });
  });
  return { sent, [Symbol.dispose]: () => stub[Symbol.dispose]() };
}

async function signIn() {
  localStorage.setItem(
    AUTHKIT_SESSION_STORAGE_KEY,
    JSON.stringify({
      ...account.config,
      ...signedInAccount.identity,
      accessToken: "test-access-token",
      refreshToken: "",
      expiresAtMs: Date.UTC(2099, 0, 1),
    }),
  );
  await account.syncFromStorage();
}

const GET = "GET publish";
const POST = "POST publish";
const showPublish = async (onClose = () => undefined) => {
  await signIn();
  return render(<InkPublishDialog target={null} open onClose={onClose} />);
};
/** Part of a sentence on screen. */
const words = (text: string) => page.getByText(text, { exact: false });
const button = (name: string | RegExp) => page.getByRole("button", { name });

/** The refusal on screen, which says more than each test checks. */
const refusal = (text: string) => page.getByRole("alert").getByText(text, { exact: false });

describe("InkPublishDialog", () => {
  it("shows what goes and what stays, then publishes a first release and ends on its page", async () => {
    using server = serve({ [GET]: [{ status: 200, body: PREVIEW }], [POST]: [published(1)] });
    await using _view = await showPublish();
    await expect.element(page.getByText(/3 files go online/)).toBeVisible();
    await expect.element(page.getByText("lib/carriage.ink")).toBeInTheDocument();
    await expect.element(page.getByText("Instructions for agents")).toBeInTheDocument();
    await expect.element(page.getByText("inkbuild.com/charlie/gantry")).toBeVisible();
    await expect.element(page.getByText("Your plan has no private projects.")).toBeVisible();
    await expect.element(page.getByRole("radio", { name: /Private/ })).toBeDisabled();
    await expect
      .element(page.getByRole("combobox", { name: "License" }))
      .toHaveTextContent("CERN-OHL-P-2.0");
    expect(server.sent.map(({ path }) => path)).toEqual([GET]);

    await page.getByLabelText("Address").fill("desk-gantry");
    await button("Publish").click();
    await expect.element(page.getByText("Release 1 is online")).toBeVisible();
    await expect.element(page.getByText("https://inkbuild.com/charlie/gantry")).toBeVisible();
    expect(server.sent.at(-1)?.body).toEqual({
      digest: "d1",
      owner: "charlie",
      name: "desk-gantry",
      file: "gantry.ink",
      message: "First release",
      revision: null,
      title: "Desk gantry",
      description: "Moves a camera over a desk.",
      license: "CERN-OHL-P-2.0",
      visibility: "public",
    });
  });

  it("asks only what changed for a project that is theirs", async () => {
    using server = serve({
      [GET]: [{ status: 200, body: { ...PREVIEW, origin: ORIGIN, project: PROJECT } }],
      [POST]: [published(3)],
    });
    await using _view = await showPublish();
    await expect.element(page.getByText("This adds release 3 to charlie/gantry.")).toBeVisible();
    expect(page.getByLabelText("Title").query()).toBeNull();
    expect(page.getByRole("radiogroup").query()).toBeNull();
    await expect.element(button("Publish release 3")).toBeDisabled();
    await page.getByLabelText("What changed?").fill("Stiffer carriage");
    await button("Publish release 3").click();
    await expect.element(page.getByText("Release 3 is online")).toBeVisible();
    expect(server.sent.at(-1)?.body).toEqual({
      digest: "d1",
      owner: "charlie",
      name: "gantry",
      id: "7",
      file: "gantry.ink",
      message: "Stiffer carriage",
      revision: 4,
    });
  });

  it("says it will fork someone else's project, once this account has a username", async () => {
    const { me } = PREVIEW;
    using server = serve({
      [GET]: [
        {
          status: 200,
          body: {
            ...PREVIEW,
            me: { ...me, username: null, privateProjects: { used: 1, limit: 5 } },
            origin: ORIGIN,
            project: { ...PROJECT, mine: false, license: "CC-BY-SA-4.0" },
          },
        },
      ],
      "POST cloud/username": [
        { status: 409, body: { code: "username-taken", error: "taken" } },
        { status: 200, body: { ...me, username: "robin" } },
      ],
      [POST]: [published(1, { ...PROJECT, owner: "robin" })],
    });
    await using _view = await showPublish();
    await expect.element(words("forked from charlie/gantry release 2")).toBeVisible();
    await expect.element(button("Publish")).toBeDisabled();
    await page.getByLabelText("Your username").fill("Will");
    await button("Use this name").click();
    await expect.element(page.getByText("That username is taken. Try another one.")).toBeVisible();
    await page.getByLabelText("Your username").fill("robin");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("inkbuild.com/robin/gantry")).toBeVisible();
    await button("Publish").click();
    await expect.element(page.getByText("Release 1 is online")).toBeVisible();
    expect(server.sent.filter(({ path }) => path === POST).map(({ body }) => body)).toEqual([
      expect.objectContaining({
        owner: "robin",
        fork: true,
        revision: null,
        license: "CC-BY-SA-4.0",
      }),
    ]);
  });

  it("names files that won't travel, and secrets, which only the person can wave through", async () => {
    const findings = [{ path: "notes/setup.md", line: 14, kind: "aws-key" }];
    using server = serve({
      [GET]: [
        {
          status: 200,
          body: { ...PREVIEW, imports: [{ path: "gantry.ink", spec: "../../parts/rail.ink" }] },
        },
      ],
      [POST]: [
        { status: 422, body: { code: "secrets", error: "x", findings, accept: "digest-9" } },
        published(1),
      ],
    });
    await using _view = await showPublish();
    await expect.element(words("gantry.ink uses ../../parts/rail.ink")).toBeVisible();
    await button("Publish").click();
    await expect.element(page.getByText("notes/setup.md, line 14: AWS key")).toBeVisible();
    await button("They’re harmless, publish").click();
    await expect.element(page.getByText("Release 1 is online")).toBeVisible();
    expect(server.sent.at(-1)?.body?.accept).toBe("digest-9");
  });

  it("asks before publishing over a release this folder hasn't seen, at once or when one appears", async () => {
    const own = (project: Json, more: Json = {}) => ({
      status: 200,
      body: { ...PREVIEW, origin: ORIGIN, project: { ...PROJECT, ...project }, ...more },
    });
    using server = serve({
      [GET]: [
        // Release 2 is here; the revision is current, but release 3 is out.
        own({ latest: 3 }),
        own({ latest: 5, revision: 9 }),
        own({ latest: 5, revision: 9 }, { digest: "d2", files: [{ path: "arm.ink", bytes: 9 }] }),
      ],
      [POST]: [
        { status: 409, body: { code: "stale", error: "x", project: { ...PROJECT, revision: 9 } } },
        { status: 409, body: { code: "review-changed", error: "x" } },
        published(6),
      ],
    });
    await using _view = await showPublish();
    await expect.element(words("newer release than this folder: release 3")).toBeVisible();
    await expect.element(button("Open release 3")).toBeVisible();
    await page.getByLabelText("What changed?").fill("Stiffer");
    await expect.element(button("Publish release 4")).toBeDisabled();
    await button("Make mine release 4").click();
    await button("Publish release 4").click();
    // It moved again meanwhile, so the answer is asked for again.
    await expect.element(words("newer release than this folder: release 5")).toBeVisible();
    await button("Make mine release 6").click();
    await button("Publish release 6").click();
    await expect.element(refusal("changed after this list was made")).toBeVisible();
    await expect.element(page.getByText(/1 file goes online/)).toBeVisible();
    await button("Publish release 6").click();
    await expect.element(page.getByText("Release 6 is online")).toBeVisible();
    expect(server.sent.at(-1)?.body).toMatchObject({ digest: "d2", revision: 9, id: "7" });
  });

  it("drops a refusal about an address once the address is another", async () => {
    using server = serve({
      [GET]: [{ status: 200, body: PREVIEW }],
      [POST]: [
        { status: 409, body: { code: "stale", error: "x", project: PROJECT } },
        published(1),
      ],
    });
    await using _view = await showPublish();
    await button("Publish").click();
    await expect.element(refusal("already have a project at charlie/gantry")).toBeVisible();
    await expect.element(button("Make mine release 3")).toBeVisible();
    await page.getByLabelText("Address").fill("gantry-2");
    expect(page.getByRole("alert").query()).toBeNull();
    expect(button("Make mine release 3").query()).toBeNull();
    await button("Publish").click();
    await expect.element(page.getByText("Release 1 is online")).toBeVisible();
    expect(server.sent.at(-1)?.body).toMatchObject({ name: "gantry-2", revision: null });
  });

  it("keeps the secrets warning until the files are other files", async () => {
    const findings = [{ path: "notes.md", line: 1, kind: "aws-key" }];
    using server = serve({
      [GET]: [
        { status: 200, body: PREVIEW },
        { status: 200, body: PREVIEW },
        { status: 200, body: { ...PREVIEW, digest: "d2" } },
      ],
      [POST]: [{ status: 422, body: { code: "secrets", error: "x", findings, accept: "a" } }],
    });
    await using _view = await showPublish();
    await button("Publish").click();
    await expect.element(refusal("look like secrets")).toBeVisible();
    await button("Check the files again").click();
    await expect.poll(() => server.sent.filter(({ path }) => path === GET).length).toBe(2);
    await expect.element(button("Check the files again")).toBeEnabled();
    await expect.element(refusal("look like secrets")).toBeVisible();
    await button("Check the files again").click();
    await expect.poll(() => page.getByRole("alert").query()).toBeNull();
  });

  it("publishes without the credit when the original can't be read any more", async () => {
    const fork = { ...PREVIEW, origin: ORIGIN, project: { ...PROJECT, mine: false } };
    using server = serve({
      [GET]: [
        { status: 200, body: { ...fork, me: { ...PREVIEW.me, username: null } } },
        { status: 200, body: fork },
        { status: 200, body: { ...fork, project: null } },
      ],
      "POST cloud/username": [{ status: 409, body: { code: "username-set", error: "set" } }],
      [POST]: [{ status: 400, body: { code: "invalid", error: "x" } }, published(1)],
    });
    await using _view = await showPublish();
    // Chosen on another computer meanwhile: the form takes that name.
    await page.getByLabelText("Your username").fill("robin");
    await button("Use this name").click();
    await expect.element(page.getByText("inkbuild.com/charlie/gantry")).toBeVisible();
    await button("Publish").click();
    await expect.element(refusal("without crediting it")).toBeVisible();
    await expect.element(words("doesn’t link back to it")).toBeVisible();
    await button("Publish").click();
    await expect.element(page.getByText("Release 1 is online")).toBeVisible();
    const sent = server.sent.filter(({ path }) => path === POST).map(({ body }) => body?.fork);
    expect(sent).toEqual([true, undefined]);
  });

  it("sets up Git in one click for a folder without it, then shows the files", async () => {
    const noGit = { status: 409, body: { code: "no-git", error: "x" } };
    using server = serve({
      [GET]: [noGit, noGit, { status: 200, body: PREVIEW }],
      "POST publish/git": [
        { status: 500, body: { code: "git-failed", error: "Check that Git is installed." } },
        { status: 200, body: { ready: true } },
      ],
    });
    await using _view = await showPublish();
    await expect.element(refusal("isn’t under Git yet")).toBeVisible();
    await button("Set up Git here").click();
    await expect.element(refusal("Check that Git is installed.")).toBeVisible();
    await button("Try again").click();
    await button("Set up Git here").click();
    await expect.element(page.getByText(/3 files go online/)).toBeVisible();
    expect(server.sent.map(({ path }) => path)).toEqual([
      GET,
      "POST publish/git",
      GET,
      "POST publish/git",
      GET,
    ]);
  });

  it("asks who may see an unpublished project, and owns up to secrets in its old releases", async () => {
    const hidden = { ...PROJECT, visibility: null };
    const findings = [{ path: "gone.md", line: 1, kind: "private-key" }];
    using server = serve({
      [GET]: [{ status: 200, body: { ...PREVIEW, origin: ORIGIN, project: hidden } }],
      [POST]: [
        { status: 422, body: { code: "secrets", error: "x", findings, accept: "digest-1" } },
        published(3),
      ],
    });
    await using _view = await showPublish();
    await expect.element(words("That includes its earlier releases.")).toBeVisible();
    await page.getByLabelText("What changed?").fill("Back");
    await button("Publish release 3").click();
    await expect.element(refusal("in an earlier release")).toBeVisible();
    await expect.element(page.getByText("gone.md, line 1: Private key")).toBeVisible();
    await button("They’re harmless, publish").click();
    await expect.element(page.getByText("Release 3 is online")).toBeVisible();
    expect(server.sent.at(-1)?.body).toMatchObject({ visibility: "public", accept: "digest-1" });
  });

  it("says a project is online again, not that nothing changed, when only its visibility did", async () => {
    using _server = serve({
      [GET]: [
        {
          status: 200,
          body: { ...PREVIEW, origin: ORIGIN, project: { ...PROJECT, visibility: null } },
        },
      ],
      [POST]: [
        {
          status: 200,
          body: { project: PROJECT, release: { n: 2 }, created: false, remembered: true },
        },
      ],
    });
    await using _view = await showPublish();
    await page.getByLabelText("What changed?").fill("Back");
    await button("Publish release 3").click();
    await expect.element(page.getByText("Release 2 is online again")).toBeVisible();
    await expect
      .element(page.getByText("Anyone can see this project again, with its earlier releases."))
      .toBeVisible();
    expect(words("Nothing changed").query()).toBeNull();
  });

  it.each([
    ["private-limit", "no room for another private project"],
    ["daily-limit", "Try again tomorrow"],
    ["quota", "storage is full"],
    ["not-a-publisher", "open to invited accounts"],
    ["unauthorized", "Sign in again to publish"],
    ["username-required", "Choose a username first"],
    ["invalid", "Ink Cloud couldn’t take this: the server’s own words"],
    ["rate-limited", "the server’s own words"],
  ])("explains %s", async (code, text) => {
    using _server = serve({
      [GET]: [{ status: 200, body: PREVIEW }],
      [POST]: [{ status: 409, body: { code, error: "the server’s own words" } }],
    });
    await using _view = await showPublish();
    await button("Publish").click();
    await expect.element(refusal(text)).toBeVisible();
  });

  it.each([
    [{ status: 401, body: { code: "signed-out" } }, "Sign in to your Ink Account to publish"],
    [{ status: 404, body: { code: "not-available" } }, "doesn’t take projects yet"],
    [{ status: 409, body: { code: "git-unreadable" } }, "couldn’t list this folder’s files"],
    [{ status: 413, body: { code: "too-large", error: "At most 1000 files." } }, "At most 1000"],
    [
      { status: 200, body: { ...PREVIEW, me: { ...PREVIEW.me, canPublish: false } } },
      "open to invited accounts",
    ],
  ])("says why there is nothing to fill in: %o", async (answer, text) => {
    using _server = serve({ [GET]: [answer] });
    await using _view = await showPublish();
    await expect.element(refusal(text)).toBeVisible();
    expect(button("Publish").query()).toBeNull();
    expect(button("Set up Git here").query()).toBeNull();
  });
});

describe("InkOpenProjectDialog", () => {
  const OPEN = "POST home/open-published";
  const downloaded = {
    status: 200,
    body: {
      path: "/p/gantry",
      name: "Desk gantry",
      primaryModelPath: "/p/gantry/gantry.ink",
      underGit: true,
    },
  };
  const defaults = {
    status: 200,
    body: { defaultParentDir: "/home/me/.ink-build/projects", homeDir: "/home/me" },
  };
  const showHost = async () => {
    askToOpenInkProject(null);
    const openFolder = vi.fn(async (_folder: InkFolderRequest): Promise<void> => undefined);
    const view = await render(<InkOpenProjectDialog openFolder={openFolder} canOpenFolder />);
    return { openFolder, [Symbol.asyncDispose]: () => view[Symbol.asyncDispose]() };
  };

  it("names a link's project and downloads only once asked to, then opens it", async () => {
    using server = serve({ [OPEN]: [downloaded], "GET home/defaults": [defaults] });
    await using host = await showHost();
    expect(openInkProjectLink("inkbuild://app/open?project=charlie/../x&release=2")).toBe(false);
    expect(page.getByRole("dialog").query()).toBeNull();
    expect(openInkProjectLink("inkbuild://app/open?project=charlie/gantry&release=2")).toBe(true);
    await expect.element(page.getByText("Open charlie/gantry?")).toBeVisible();
    await expect.element(page.getByText("Release 2")).toBeVisible();
    const downloads = () => server.sent.filter(({ path }) => path === OPEN);
    expect(downloads()).toEqual([]);

    // A folder already downloaded is opened again, not downloaded again.
    host.openFolder.mockRejectedValueOnce(new Error("Not connected"));
    await button("Download and open").click();
    await expect.element(page.getByText("Not connected")).toBeVisible();
    await button("Open project").click();
    await expect.poll(() => page.getByRole("dialog").query()).toBeNull();
    expect(downloads().map(({ body }) => body)).toEqual([
      { owner: "charlie", project: "gantry", release: 2, origin: null },
    ]);
    expect(host.openFolder).toHaveBeenLastCalledWith({
      path: "/p/gantry",
      title: "Desk gantry",
      model: "/p/gantry/gantry.ink",
    });
  });

  it("says so when the project it opened isn't under Git", async () => {
    using _server = serve({
      [OPEN]: [{ status: 200, body: { ...downloaded.body, underGit: false } }],
      "GET home/defaults": [defaults],
    });
    askToOpenInkProject(null);
    const openFolder = vi.fn(async () => undefined);
    await using _view = await render(
      <ToastProvider>
        <InkOpenProjectDialog openFolder={openFolder} canOpenFolder />
      </ToastProvider>,
    );
    openInkProjectLink("inkbuild://app/open?project=charlie/gantry&release=2");
    await button("Download and open").click();
    await expect.element(page.getByText("This project isn’t under Git yet")).toBeVisible();
    expect(openFolder).toHaveBeenCalledOnce();
  });

  it("takes a pasted page address and explains one it can't open", async () => {
    await account.signOut();
    using _desktop = stubGlobal("desktopBridge", {
      connectConfig,
      getLocalEnvironmentEnabled: () => true,
    });
    using server = serve({
      [OPEN]: [
        { status: 404, body: { code: "not-found", error: "not found" } },
        { status: 422, body: { error: "This release has a file Ink Build won’t write: “x”." } },
      ],
      "GET home/defaults": [defaults],
    });
    await using host = await showHost();
    askToOpenInkProject("paste");
    const address = page.getByLabelText("Project page address");
    await address.fill("https://inkbuild.com/pricing");
    await expect.element(page.getByText("Paste the address of a project’s page.")).toBeVisible();
    await expect.element(button("Download and open")).toBeDisabled();
    await address.fill("inkbuild.com/charlie/gantry");
    await expect.element(page.getByText("charlie/gantry, the latest release")).toBeVisible();
    await button("Download and open").click();
    await expect.element(refusal("or it’s private")).toBeVisible();
    await expect.element(button("Sign in")).toBeVisible();
    await button("Download and open").click();
    await expect.element(refusal("won’t write")).toBeVisible();
    expect(server.sent.find(({ path }) => path === OPEN)?.body).toEqual({
      owner: "charlie",
      project: "gantry",
      release: null,
      origin: "https://inkbuild.com",
    });
    expect(host.openFolder).not.toHaveBeenCalled();
  });
});
