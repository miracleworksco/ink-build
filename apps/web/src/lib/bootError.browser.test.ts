import { expect, it, vi } from "vite-plus/test";

import { showBootError } from "./bootError";

it("offers the Ink Build bug form without sending browser users to upstream triage", () => {
  const shell = document.createElement("div");
  shell.id = "boot-shell";
  document.body.append(shell);
  using _shell = { [Symbol.dispose]: () => shell.remove() };
  using _log = vi.spyOn(console, "error").mockImplementation(() => {});

  showBootError(new Error("Startup failed"));
  shell.querySelector("summary")?.click();
  const link = shell.querySelector<HTMLAnchorElement>("#boot-error-report a");
  expect(link).toBeVisible();
  if (!link) throw new Error("Missing issue link");
  const issue = new URL(link.href);
  expect(issue.origin + issue.pathname).toBe(
    "https://github.com/miracleworksco/ink-build/issues/new",
  );
  expect(issue.searchParams.get("template")).toBe("bug_report.yml");
  expect(shell.querySelector("#boot-error-command")).not.toBeVisible();
});
