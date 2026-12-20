import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import type { EnvironmentId } from "@t3tools/contracts";

import { useEnvironmentHttpBaseUrl } from "../state/environments";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { isInkStaticOrigin } from "./inkApi";

const sameOrigin = Atom.make<EnvironmentId | null>(null);

/** Packaged desktop serves static assets only. Wait for its server before requesting local APIs. */
export function useInkRequestHost(
  environmentId: EnvironmentId | null | undefined,
): EnvironmentId | null | undefined {
  const desktopLocal = !environmentId && isInkStaticOrigin();
  const localEnvironmentId = useAtomValue(desktopLocal ? localEnvironmentIdAtom : sameOrigin);
  const baseUrl = useEnvironmentHttpBaseUrl(localEnvironmentId);
  if (!desktopLocal) return environmentId ?? null;
  return baseUrl ? localEnvironmentId : undefined;
}
