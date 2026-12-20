import * as labels from "@t3tools/client-runtime/contract-labels";
import { brandAppText } from "./features";

export function managedUpdatesDenial(...args: Parameters<typeof labels.managedUpdatesDenial>) {
  const denial = labels.managedUpdatesDenial(...args);
  return denial === undefined ? undefined : brandAppText(denial);
}

export function managedUpdatesMessage(...args: Parameters<typeof labels.managedUpdatesMessage>) {
  return brandAppText(labels.managedUpdatesMessage(...args));
}

export function managedNightlyDeniedMessage(
  ...args: Parameters<typeof labels.managedNightlyDeniedMessage>
) {
  return brandAppText(labels.managedNightlyDeniedMessage(...args));
}
