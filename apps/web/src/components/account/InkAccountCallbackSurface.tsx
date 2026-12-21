import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import {
  inkAccount,
  inkSignInFailure,
  safeReturnPath,
  startInkSignIn,
} from "../../cloud/inkAccount";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Spinner } from "../ui/spinner";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";

// The callback replaces the whole document. Carry only a one-shot flag in this tab.
const SIGN_IN_COMPLETE = "ink:sign-in-complete";

export function InkSignInConfirmation() {
  const gt = useGT();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume the callback flag once after the app returns
  useEffect(() => {
    try {
      if (!sessionStorage.getItem(SIGN_IN_COMPLETE)) return;
      sessionStorage.removeItem(SIGN_IN_COMPLETE);
    } catch {
      return;
    }
    toastManager.add({ type: "success", title: gt`Signed in to Ink Build` });
  }, [gt]);
  return null;
}

/** Where AuthKit redirects after sign-in, in browsers and (via the desktop deep link) in Electron. */
export function InkAccountCallbackSurface() {
  const gt = useGT();
  const [failure, setFailure] = useState<string | null>(null);
  // A sign-in code can be exchanged once; StrictMode runs this effect twice.
  const started = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exchanges the one-time AuthKit code from the URL once on mount
  useEffect(() => {
    if (started.current || !inkAccount) return;
    started.current = true;
    inkAccount.completeSignIn(window.location.href).then(
      ({ returnTo }) => {
        try {
          sessionStorage.setItem(SIGN_IN_COMPLETE, "1");
        } catch {
          // Blocked session storage must not prevent returning to the app.
        }
        window.location.replace(safeReturnPath(returnTo));
      },
      (error: unknown) => setFailure(inkSignInFailure(error)),
    );
  }, []);

  if (failure !== null) {
    return (
      <StandalonePage compact>
        <StandalonePageHeader
          title={gt`Sign-in did not finish`}
          description={
            <span role="alert" className="wrap-anywhere select-text">
              {failure}
            </span>
          }
        />
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            type="button"
            onClick={() =>
              void startInkSignIn("/").catch((error: unknown) =>
                setFailure(inkSignInFailure(error)),
              )
            }
          >
            <T>Sign in again</T>
          </Button>
          <Button type="button" variant="outline" onClick={() => window.location.replace("/")}>
            <T>Back to Ink Build</T>
          </Button>
        </div>
      </StandalonePage>
    );
  }

  return (
    <StandalonePage compact>
      <StandalonePageHeader
        context={<Spinner size="lg" />}
        title={gt`Signing you in`}
        description={gt`One moment while your Ink account connects.`}
      />
    </StandalonePage>
  );
}
