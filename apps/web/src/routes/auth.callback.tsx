import { createFileRoute, redirect } from "@tanstack/react-router";

import { inkAccount } from "../cloud/inkAccount";
import { InkAccountCallbackSurface } from "../components/account/InkAccountCallbackSurface";

export const Route = createFileRoute("/auth/callback")({
  beforeLoad: () => {
    if (!inkAccount) {
      throw redirect({ to: "/", replace: true });
    }
  },
  component: InkAccountCallbackSurface,
});
