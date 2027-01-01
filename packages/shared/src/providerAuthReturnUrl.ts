import { isLoopbackHost } from "./preview.ts";

export function providerAuthReturnUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const input = new URL(value);
    if (input.username || input.password) return undefined;
    const desktop = ["t3code:", "t3code-dev:"].includes(input.protocol) && input.host === "app";
    // The desktop router keeps its path in the fragment. Validate that path exactly as
    // we would a direct app link, keeping the host fixed and discarding outer parameters.
    const url =
      desktop && input.pathname === "/" && input.hash.startsWith("#/")
        ? new URL(`${input.protocol}//app${input.hash.slice(1)}`)
        : input;
    const web =
      ["http:", "https:"].includes(url.protocol) &&
      (isLoopbackHost(url.hostname) || url.origin === "https://app.ink.build");
    if (
      (!desktop && !web) ||
      (url.pathname !== "/welcome" &&
        url.pathname !== "/settings" &&
        !url.pathname.startsWith("/settings/"))
    )
      return undefined;
    for (const key of Array.from(url.searchParams.keys())) {
      if (
        url.pathname === "/welcome" ||
        !["machine", "project", "checkout", "environmentId", "instanceId"].includes(key)
      ) {
        url.searchParams.delete(key);
      }
    }
    if (url.pathname !== "/welcome" || !/^#agents:[\w-]+$/u.test(url.hash)) url.hash = "";
    return url.toString();
  } catch {
    return undefined;
  }
}
