import {
  AUTHKIT_SESSION_STORAGE_KEY,
  type AuthkitAccount,
  type AuthkitAccountState,
  type AuthkitAccountStorage,
  createAuthkitAccount,
  isAuthkitSignInError,
} from "@t3tools/client-runtime/relay";
import { AUTHKIT_CALLBACK_PATH } from "@t3tools/shared/connectAuth";
import { msg } from "gt-react";
import { useSyncExternalStore } from "react";

import { m } from "../i18n/messages";
import { resolveCloudPublicConfig } from "./publicConfig";

// Private windows and blocked site data throw on access; treat them as empty storage.
const browserStorage: AuthkitAccountStorage = {
  get: async (key) => {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set: async (key, value) => {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      throw new Error("Could not save sign-in data. Check that local storage is available.");
    }
  },
  remove: async (key) => {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Nothing stored to remove.
    }
  },
};

function createBrowserInkAccount(): AuthkitAccount | null {
  if (typeof window === "undefined") return null;
  // Sign-in needs only AuthKit; Connect relay linking layers on top when a relay is configured.
  const { authkitDomain, workosClientId } = resolveCloudPublicConfig();
  if (!authkitDomain || !workosClientId) return null;
  return createAuthkitAccount(
    { domain: authkitDomain, clientId: workosClientId },
    {
      storage: browserStorage,
      randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
      sha256: async (data) =>
        new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(data))),
    },
  );
}

/** The Ink account (WorkOS AuthKit) for this client, or null when the build has no AuthKit config. */
export const inkAccount = createBrowserInkAccount();

// Another tab signed in, out, or rotated the session; follow it so tabs never disagree.
if (inkAccount) {
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === AUTHKIT_SESSION_STORAGE_KEY) {
      void inkAccount.syncFromStorage();
    }
  });
}

/** `returnTo` survives a round trip through storage, so allow only same-origin relative paths. */
export function safeReturnPath(returnTo: string | null | undefined): string {
  if (!returnTo || !returnTo.startsWith("/") || /^\/[/\\]/u.test(returnTo)) return "/";
  try {
    const base = "https://here.invalid";
    const url = new URL(returnTo, base);
    return url.origin === base ? `${url.pathname}${url.search}${url.hash}` : "/";
  } catch {
    return "/";
  }
}

function currentReturnPath(): string {
  const { pathname, search, hash } = window.location;
  return pathname === AUTHKIT_CALLBACK_PATH ? "/" : `${pathname}${search}${hash}`;
}

/**
 * Starts AuthKit sign-in. Browsers navigate to AuthKit and come back to `/auth/callback`; desktop
 * opens the system browser, and the OS hands the `inkbuild://app/auth/callback` link back.
 */
export async function startInkSignIn(
  returnTo: string = currentReturnPath(),
  options: { readonly forceLogin?: boolean; readonly screenHint?: "sign-up" | "sign-in" } = {},
): Promise<void> {
  if (!inkAccount) throw new Error("Ink account sign-in is not configured.");
  // Keep PKCE storage on the existing renderer origin. Only Ink Build owns the return link.
  const origin = window.desktopBridge
    ? window.location.protocol === "t3code-dev:"
      ? "inkbuild-dev://app"
      : "inkbuild://app"
    : window.location.origin;
  const authorizeUrl = await inkAccount.beginSignIn({
    redirectUri: `${origin}${AUTHKIT_CALLBACK_PATH}`,
    returnTo,
    ...options,
  });
  if (window.desktopBridge) {
    if (!(await window.desktopBridge.openExternal(authorizeUrl).catch(() => false))) {
      throw new Error("Could not open the sign-in page in your browser.");
    }
    return;
  }
  window.location.assign(authorizeUrl);
}

export async function signOutOfInkAccount(): Promise<void> {
  await inkAccount?.signOut();
}

const SIGNED_OUT: AuthkitAccountState = { _tag: "SignedOut" };
const subscribeNothing = () => () => undefined;
const signedOut = () => SIGNED_OUT;

export function useInkAccountState(): AuthkitAccountState {
  return useSyncExternalStore(
    inkAccount?.subscribe ?? subscribeNothing,
    inkAccount?.getState ?? signedOut,
  );
}

/** Mirrors the shape callers used for auth state: loaded once the stored session was read. */
export function useInkAccount() {
  const state = useInkAccountState();
  return {
    isLoaded: state._tag !== "Loading",
    isSignedIn: state._tag === "SignedIn",
    identity: state._tag === "SignedIn" ? state.identity : null,
    userId: state._tag === "SignedIn" ? state.identity.userId : null,
  };
}

/** Never log callback URLs, response bodies or raw errors from the browser. */
export function inkSignInFailure(error: unknown): string {
  if (isAuthkitSignInError(error)) {
    console.warn("[Ink Build] Sign-in failed", {
      reason: error.reason,
      status: error.status,
      detail: error.detail,
    });
    return error.message;
  }
  return error instanceof Error && error.message
    ? error.message
    : m(msg("Could not sign in. Try again."));
}

/** Starts sign-in from an event handler, returning to the current page. */
export function openInkSignIn(): Promise<void> {
  return startInkSignIn().catch(async (error: unknown) => {
    const { toastManager } = await import("../components/ui/toast");
    toastManager.add({
      type: "error",
      title: m(msg("Could not sign in")),
      description: inkSignInFailure(error),
    });
  });
}
