import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { useEnvironmentHttpBaseUrl } from "../state/environments";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { expectsPrimaryEnvironment } from "../state/shell";
import { isInkStaticOrigin } from "./inkApi";

const sameOrigin = Atom.make<EnvironmentId | null>(null);

/** Packaged desktop serves static assets only. Wait for its server before requesting local APIs. */
export function useInkRequestHost(
  environmentId: EnvironmentId | null | undefined,
): EnvironmentId | null | undefined {
  const staticClient = !environmentId && (isInkStaticOrigin() || !expectsPrimaryEnvironment());
  const localEnvironmentId = useAtomValue(staticClient ? localEnvironmentIdAtom : sameOrigin);
  const baseUrl = useEnvironmentHttpBaseUrl(localEnvironmentId);
  if (!staticClient) return environmentId ?? null;
  return baseUrl ? localEnvironmentId : undefined;
}
