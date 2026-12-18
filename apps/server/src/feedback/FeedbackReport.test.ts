import { expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { FeedbackInput } from "./FeedbackReport.ts";

it("only accepts known Ink categories and needs no prose to report a catalog gap", () => {
  const decode = Schema.decodeUnknownSync(FeedbackInput);
  const gap = { kind: "missing_capability", subject: "parts_motor" };
  expect(decode(gap)).toEqual({
    ...gap,
    expected: "",
    actual: "",
    workaround: "",
    userRequested: false,
  });
  expect(() => decode({ ...gap, subject: "private-project-name" })).toThrow();
  expect(() => decode({ ...gap, kind: "unlisted" })).toThrow();
});
