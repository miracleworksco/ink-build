import { useState } from "react";

import { openInkSignIn } from "../../cloud/inkAccount";

/** A second click would overwrite the pending sign-in request the browser returns to. */
export function useInkSignIn() {
  const [startingSignIn, setStartingSignIn] = useState(false);
  const signIn = () => {
    if (startingSignIn) return;
    setStartingSignIn(true);
    void openInkSignIn().finally(() => setStartingSignIn(false));
  };
  return { startingSignIn, signIn };
}
