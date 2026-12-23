import { isInkProjectName } from "@t3tools/shared/inkProjectLinks";

import type {
  InkPublishedProject,
  InkPublishPreview,
  InkPublishRefusal,
  InkPublishRequest,
  InkVisibility,
} from "./inkPublishApi";

export const DEFAULT_LICENSE = "CERN-OHL-P-2.0";

/** What the person fills in. Until they touch a field it follows the preview. */
export interface PublishDraft {
  readonly username: string;
  readonly title: string;
  readonly name: string;
  readonly description: string;
  readonly license: string;
  readonly visibility: InkVisibility;
  readonly message: string;
  readonly file: string;
  /** The project they agreed to publish after, as they saw it. */
  readonly after: InkPublishedProject | null;
}

export function publishDraft(
  preview: InkPublishPreview,
  edits: Partial<PublishDraft>,
): PublishDraft {
  const draft = {
    username: "",
    title: preview.title,
    name: preview.name,
    description: preview.description,
    license: preview.project?.license || DEFAULT_LICENSE,
    visibility: "public" as const,
    message: "",
    after: null,
    ...edits,
  };
  const { file } = edits;
  return { ...draft, file: file && preview.models.includes(file) ? file : preview.file };
}

export type PublishDestination =
  | {
      /** The next release of a project of theirs. */
      readonly kind: "release";
      readonly project: InkPublishedProject;
      /** What this folder hasn't seen of it, which they must answer before publishing over it. */
      readonly ask: "newer-release" | "stale" | null;
    }
  | {
      /** A new project crediting someone else's. */
      readonly kind: "fork";
      readonly from: NonNullable<InkPublishPreview["origin"]>;
    }
  | {
      readonly kind: "first";
      /** Where the folder came from, when that can't be read any more. */
      readonly gone: InkPublishPreview["origin"];
    };

/** Where publishing this preview goes: the one place that decides between the three. */
export function publishDestination(
  { origin, project }: InkPublishPreview,
  after: InkPublishedProject | null,
): PublishDestination {
  const own = project?.mine ? project : null;
  // An answer about a project that has changed again since is no answer.
  if (after && !(own?.id === after.id && own.revision !== after.revision))
    return { kind: "release", project: after, ask: null };
  if (own && origin) {
    // Settings may have moved on without a release, and a release may be old at any revision.
    const ask =
      origin.release < own.latest
        ? "newer-release"
        : origin.revision === own.revision
          ? null
          : "stale";
    return { kind: "release", project: own, ask };
  }
  return project && origin ? { kind: "fork", from: origin } : { kind: "first", gone: origin };
}

/** Whether publishing decides who sees the project: its first time, or after it was unpublished. */
export const asksVisibility = (to: PublishDestination) =>
  to.kind !== "release" || to.project.visibility === null;

export function readyToPublish(
  { me }: InkPublishPreview,
  draft: PublishDraft,
  to: PublishDestination,
): boolean {
  if (me.username === null) return false;
  return to.kind === "release"
    ? to.ask === null && draft.message.trim() !== ""
    : draft.title.trim() !== "" && isInkProjectName(me.username, draft.name.trim());
}

export function publishRequest(
  { me, digest }: InkPublishPreview,
  draft: PublishDraft,
  to: PublishDestination,
  { firstMessage, accept }: { readonly firstMessage: string; readonly accept?: string },
): InkPublishRequest {
  const { file, visibility, license } = draft;
  return {
    digest,
    file,
    ...(to.kind === "release"
      ? {
          owner: to.project.owner,
          name: to.project.name,
          id: to.project.id,
          revision: to.project.revision,
          message: draft.message.trim(),
        }
      : {
          owner: me.username ?? "",
          name: draft.name.trim(),
          revision: null,
          message: firstMessage,
          title: draft.title.trim(),
          description: draft.description.trim(),
          license,
          ...(to.kind === "fork" ? { fork: true } : {}),
        }),
    ...(asksVisibility(to) ? { visibility } : {}),
    ...(accept ? { accept } : {}),
  };
}

/** A refusal, and what was on screen when it came: it says nothing about anything else. */
export interface PendingRefusal extends InkPublishRefusal {
  readonly digest: string;
  readonly name: string;
}

/** Secrets are in the files, so only other files answer them. The rest is about the address too. */
export const refusalStands = (
  { code, digest, name }: PendingRefusal,
  now: { readonly digest: string; readonly name: string },
) => digest === now.digest && (code.startsWith("secrets") || name === now.name);
