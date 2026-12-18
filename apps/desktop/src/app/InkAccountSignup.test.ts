import { expect, it, vi } from "vite-plus/test";
import { inkAccountBrowserUrl } from "./InkAccountSignup.ts";

const host = "auth.ink.build";
const params = "state=example&redirect_uri=inkbuild%3A%2F%2Fapp%2Fauth%2Fcallback";
const authorize = `https://${host}/oauth2/authorize?${params}&screen_hint=sign-up`;
const session = `https://${host}/?authorization_session_id=example&${params}`;

it("opens AuthKit registration in the original authorization session", async () => {
  const request = vi.fn(async () => Response.redirect(session, 302));
  expect(await inkAccountBrowserUrl(authorize, host, request)).toBe(
    session.replace("/?", "/sign-up?"),
  );
  expect(request).toHaveBeenCalledWith(
    new URL(authorize),
    expect.objectContaining({ redirect: "manual", credentials: "omit" }),
  );
});

it("leaves sign-in and unrelated links to the browser and rejects unexpected redirects", async () => {
  const request = vi.fn(async () => Response.redirect(session.replace(host, "other.example"), 302));
  for (const url of [
    authorize.replace("sign-up", "sign-in"),
    authorize.replace(host, "other.example"),
  ]) {
    expect(await inkAccountBrowserUrl(url, host, request)).toBe(url);
  }
  expect(request).not.toHaveBeenCalled();
  expect(await inkAccountBrowserUrl(authorize, host, request)).toBe(authorize);
  request.mockRejectedValueOnce(new Error("Offline"));
  expect(await inkAccountBrowserUrl(authorize, host, request)).toBe(authorize);
});
