import { mSource, type M, type Msg } from "gt-react";

export { getLocale as getActiveLocale } from "gt-react";
export type MessageResolver = M;

// Ink callbacks outside React resolve labels synchronously, including before startup.
let messages: M = mSource;
export function setInkMessages(next: M) {
  messages = next;
}
export const m = ((message, values) => messages(message, values)) as M;

/** `T` as a constant table holds it: its `label` is still a `msg()` message for `m()` to resolve. */
export type Unresolved<T> = T extends unknown
  ? Omit<T, "label"> & { readonly label: string | Msg }
  : never;
