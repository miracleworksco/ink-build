import { describe, expect, it } from "vite-plus/test";

import {
  asksVisibility,
  publishDestination,
  publishDraft,
  publishRequest,
  readyToPublish,
  refusalStands,
} from "./inkPublish.logic";
import type { InkPublishedProject, InkPublishPreview } from "./inkPublishApi";

const project: InkPublishedProject = {
  id: "7",
  owner: "charlie",
  name: "gantry",
  title: "Desk gantry",
  license: "MIT",
  visibility: "public",
  revision: 4,
  url: "https://inkbuild.com/charlie/gantry",
  latest: 2,
  mine: true,
};
const origin = { owner: "charlie", project: "gantry", release: 2, revision: 4 };
const preview: InkPublishPreview = {
  me: { username: "charlie", canPublish: true, privateProjects: { used: 0, limit: 0 } },
  host: "inkbuild.com",
  name: "gantry",
  title: "Desk gantry",
  description: "",
  files: [],
  leftOut: [],
  digest: "d1",
  imports: [],
  models: ["gantry.ink", "lib/arm.ink"],
  file: "gantry.ink",
  origin: null,
  project: null,
};
const from = (more: Partial<InkPublishPreview>) => ({ ...preview, ...more });
const mine = (more: Partial<InkPublishedProject> = {}) =>
  from({ origin, project: { ...project, ...more } });

describe("where a publish goes", () => {
  it.each([
    ["a folder never published", preview, { kind: "first", gone: null }],
    ["an original that is gone", from({ origin }), { kind: "first", gone: origin }],
    ["someone else's project", mine({ mine: false }), { kind: "fork", from: origin }],
    ["their own", mine(), { kind: "release", project, ask: null }],
  ])("%s", (_, look, to) => expect(publishDestination(look, null)).toEqual(to));

  it("asks before publishing over what the folder hasn't seen, whatever the revision says", () => {
    const ask = (look: InkPublishPreview, after: InkPublishedProject | null = null) => {
      const to = publishDestination(look, after);
      return to.kind === "release" ? to.ask : to.kind;
    };
    const old = from({ origin: { ...origin, release: 1 }, project });
    expect(ask(old)).toBe("newer-release");
    expect(ask(mine({ revision: 5 }))).toBe("stale");
    expect(ask(mine({ revision: 5, latest: 3 }))).toBe("newer-release");
    // Answered, until the project changes again.
    expect(ask(old, project)).toBeNull();
    expect(ask(from({ origin, project: { ...project, revision: 6, latest: 3 } }), project)).toBe(
      "newer-release",
    );
    // Agreeing to a project already at the address makes this its next release.
    expect(ask(mine({ mine: false }), { ...project, id: "9" })).toBeNull();
  });

  it("asks who may see it the first time, and again after it was unpublished", () => {
    expect(asksVisibility(publishDestination(preview, null))).toBe(true);
    expect(asksVisibility(publishDestination(mine(), null))).toBe(false);
    expect(asksVisibility(publishDestination(mine({ visibility: null }), null))).toBe(true);
  });
});

describe("what is sent", () => {
  it("keeps edits over a fresh look, but never a main model that no longer goes", () => {
    const edits = { title: "Mine", file: "lib/arm.ink" };
    expect(publishDraft(preview, edits)).toMatchObject({ ...edits, license: "CERN-OHL-P-2.0" });
    const fewer = from({ models: ["gantry.ink"], title: "New", description: "New" });
    expect(publishDraft(fewer, edits)).toMatchObject({
      title: "Mine",
      description: "New",
      file: "gantry.ink",
    });
  });

  it("names the project as it was seen, and only what a later release changes", () => {
    const look = mine();
    const to = publishDestination(look, null);
    const draft = publishDraft(look, { message: " Stiffer " });
    expect(readyToPublish(look, publishDraft(look, {}), to)).toBe(false);
    expect(readyToPublish(look, draft, to)).toBe(true);
    expect(publishRequest(look, draft, to, { firstMessage: "First" })).toEqual({
      digest: "d1",
      file: "gantry.ink",
      owner: "charlie",
      name: "gantry",
      id: "7",
      revision: 4,
      message: "Stiffer",
    });
  });
});

it("a refusal stands only for what it was about", () => {
  const now = { digest: "d1", name: "gantry" };
  const taken = { code: "name-taken", error: "", ...now };
  const secrets = { ...taken, code: "secrets" };
  expect(refusalStands(taken, now)).toBe(true);
  expect(refusalStands(taken, { ...now, name: "gantry-2" })).toBe(false);
  expect(refusalStands(secrets, { ...now, name: "gantry-2" })).toBe(true);
  expect(refusalStands(secrets, { ...now, digest: "d2" })).toBe(false);
});
