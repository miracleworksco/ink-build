import { describe, expect, it } from "vite-plus/test";

import { isInkProjectName, parseInkOpenLink, parsePastedInkProject } from "./inkProjectLinks.ts";

describe("parseInkOpenLink", () => {
  it("reads the one form a project page links", () => {
    const gantry = { owner: "charlie-l", project: "Gantry_v2.1", release: 12 };
    const query = "app/open?project=charlie-l/Gantry_v2.1&release=12";
    expect(parseInkOpenLink(`inkbuild://${query}`)).toEqual(gantry);
    // As desktop's launch code hands it on, and from a dev build.
    expect(parseInkOpenLink(`t3code://${query}`)).toEqual(gantry);
    expect(parseInkOpenLink(`inkbuild-dev://${query}`)).toEqual(gantry);
  });

  it.each([
    "inkbuild://app/open?project=charlie/gantry",
    "inkbuild://app/open?release=1&project=charlie/gantry",
    "inkbuild://app/open?project=charlie/gantry&release=1&server=https://evil.test",
    "inkbuild://app/open?project=charlie/gantry&release=1#x",
    "inkbuild://app/open?project=charlie/gantry&release=1\n",
    "inkbuild://app/open?project=charlie/gantry&release=0",
    "inkbuild://app/open?project=charlie/gantry&release=-1",
    "inkbuild://app/open?project=charlie/gantry&release=1e3",
    "inkbuild://app/open?project=charlie/gantry&release=latest",
    "inkbuild://app/open?project=charlie/gantry&release=99999999999999999999",
    "inkbuild://app/open?project=charlie%2Fgantry&release=1",
    "inkbuild://app/open?project=charlie/..&release=1",
    "inkbuild://app/open?project=../gantry&release=1",
    "inkbuild://app/open?project=charlie/gantry/../../me&release=1",
    "inkbuild://app/open?project=charlie/.git&release=1",
    "inkbuild://app/open?project=charlie\\gantry&release=1",
    "inkbuild://app/open?project=Charlie/gantry&release=1",
    "inkbuild://app/open?project=-charlie/gantry&release=1",
    "inkbuild://app/open?project=char--lie/gantry&release=1",
    "inkbuild://app/open?project=c/gantry&release=1",
    `inkbuild://app/open?project=${"a".repeat(40)}/gantry&release=1`,
    `inkbuild://app/open?project=charlie/${"a".repeat(65)}&release=1`,
    "inkbuild://user@app/open?project=charlie/gantry&release=1",
    "inkbuild://app:80/open?project=charlie/gantry&release=1",
    "inkbuild://evil/open?project=charlie/gantry&release=1",
    "inkbuild://app/open/?project=charlie/gantry&release=1",
    "https://app/open?project=charlie/gantry&release=1",
    " inkbuild://app/open?project=charlie/gantry&release=1",
  ])("refuses %j", (link) => expect(parseInkOpenLink(link)).toBeNull());
});

describe("parsePastedInkProject", () => {
  it.each([
    ["https://inkbuild.com/charlie/gantry", null],
    ["  inkbuild.com/charlie/gantry/ ", null],
    ["https://inkbuild.com/charlie/gantry?tab=files#readme", null],
    ["https://inkbuild.com/charlie/gantry/releases/3", 3],
    ["https://inkbuild.com/charlie/gantry/releases/3/files/src/a.ink", 3],
  ])("reads %s", (address, release) =>
    expect(parsePastedInkProject(address)).toEqual({
      owner: "charlie",
      project: "gantry",
      release,
      origin: "https://inkbuild.com",
    }),
  );

  it("reads the Open in Ink Build link too", () =>
    expect(parsePastedInkProject("inkbuild://app/open?project=charlie/gantry&release=3")).toEqual({
      owner: "charlie",
      project: "gantry",
      release: 3,
      origin: null,
    }));

  it.each([
    "",
    "charlie",
    "https://inkbuild.com/charlie",
    "https://inkbuild.com/s/AbCdEf12345",
    "https://user:pass@inkbuild.com/charlie/gantry",
    "https://inkbuild.com/charlie/gantry/settings",
    "https://inkbuild.com/charlie/%2e%2e",
    "https://inkbuild.com/charlie/%2Egit",
    "file:///charlie/gantry",
    "javascript://x/charlie/gantry",
    "inkbuild://app/open?project=charlie/gantry",
  ])("refuses %j", (address) => expect(parsePastedInkProject(address)).toBeNull());
});

it("names only projects that fit in a URL path", () => {
  expect(isInkProjectName("charlie", "gantry")).toBe(true);
  expect(isInkProjectName("charlie", "../me")).toBe(false);
  expect(isInkProjectName("a/b", "gantry")).toBe(false);
});
