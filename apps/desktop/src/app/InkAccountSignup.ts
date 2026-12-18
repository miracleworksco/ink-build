// AuthKit's OIDC endpoint currently accepts screen_hint but still redirects both
// hints to its sign-in page. Use the same session URL as its own Sign up link.
// If the hosted flow changes, let the browser handle the original request.
export async function inkAccountBrowserUrl(
  url: string,
  hostname: string | undefined,
  request: typeof fetch = fetch,
): Promise<string> {
  if (!hostname || !url.startsWith(`https://${hostname}/oauth2/authorize?`)) return url;
  try {
    const authorize = new URL(url);
    if (authorize.searchParams.get("screen_hint") !== "sign-up") return url;
    const response = await request(authorize, {
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.timeout(5000),
    });
    const location = response.headers.get("location");
    if (response.status !== 302 || !location) return url;
    const signup = new URL(location, authorize);
    if (
      signup.origin !== authorize.origin ||
      signup.pathname !== "/" ||
      !signup.searchParams.get("authorization_session_id") ||
      signup.searchParams.get("state") !== authorize.searchParams.get("state") ||
      signup.searchParams.get("redirect_uri") !== authorize.searchParams.get("redirect_uri")
    )
      return url;
    signup.pathname = "/sign-up";
    return signup.toString();
  } catch {
    return url;
  }
}
