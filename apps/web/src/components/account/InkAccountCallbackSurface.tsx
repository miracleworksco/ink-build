import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { inkAccount, safeReturnPath, startInkSignIn } from "../../cloud/inkAccount";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";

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
      ({ returnTo }) => window.location.replace(safeReturnPath(returnTo)),
      (error: unknown) => setFailure(error instanceof Error ? error.message : String(error)),
    );
  }, []);

  if (failure !== null) {
    return (
      <StandalonePage>
        <StandalonePageHeader
          context={gt`Ink account`}
          title={gt`Sign-in did not finish`}
          description={failure}
        />
        <div className="mt-6 flex gap-2">
          <Button
            type="button"
            onClick={() =>
              void startInkSignIn("/").catch(() => setFailure(gt`Could not sign in. Try again.`))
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
    <StandalonePage>
      <StandalonePageHeader
        context={gt`Ink account`}
        title={gt`Signing you in`}
        description={gt`One moment while your Ink account connects.`}
      />
      <Spinner className="mt-6" size="lg" tone="muted" />
    </StandalonePage>
  );
}
