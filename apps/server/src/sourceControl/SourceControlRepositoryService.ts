import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the one call that removes a folder only if it is empty; FileSystem has none.
import * as NodeFSP from "node:fs/promises";

import { GitCommandError, type GitCommandFailureReason } from "@t3tools/contracts/git";
import {
  SourceControlProviderError,
  SourceControlRepositoryError,
  SourceControlProviderKind,
  type SourceControlCloneRepositoryInput,
  type SourceControlCloneRepositoryResult,
  type SourceControlCloneProtocol,
  type SourceControlPublishHostInput,
  type SourceControlPublishHostResult,
  type SourceControlPublishRepositoryInput,
  type SourceControlPublishRepositoryResult,
  type SourceControlRepositoryCloneUrls,
  type SourceControlRepositoryInfo,
  type SourceControlRepositoryLookupInput,
} from "@t3tools/contracts/sourceControl";

import * as ServerConfig from "../config.ts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import {
  gitLfsDownloadProgressLine,
  isGitFilterProgressLine,
  parseGitCloneProgressLine,
  type GitCloneProgressLine,
} from "../project/gitCloneProgress.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as SourceControlProvider from "@t3tools/source-control-core/server/SourceControlProvider";
import * as SourceControlProviderRegistry from "./SourceControlProviderRegistry.ts";
import { sourceControlDefinitions } from "./sourceControlDefinitions.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { cloneUrlForProtocol, cloneUrlProtocol } from "@t3tools/shared/cloneUrl";
const isSourceControlRepositoryError = Schema.is(SourceControlRepositoryError);
const isSourceControlProviderError = Schema.is(SourceControlProviderError);
const isGitCommandError = Schema.is(GitCommandError);

export class SourceControlRepositoryService extends Context.Service<
  SourceControlRepositoryService,
  {
    readonly lookupRepository: (
      input: SourceControlRepositoryLookupInput,
    ) => Effect.Effect<SourceControlRepositoryInfo, SourceControlRepositoryError>;
    /** Refuses a destination that is not empty, or that cannot be cloned into safely. */
    readonly prepareClone: (
      input: SourceControlCloneRepositoryInput,
    ) => Effect.Effect<SourceControlPreparedClone, SourceControlRepositoryError>;
    /**
     * Clones into a private folder beside the destination and renames the result over the empty
     * destination once it is whole. Git never works in the destination itself: its own clean-up of a
     * clone that fails or is cancelled empties the folder, with anything saved there meanwhile.
     */
    readonly cloneRepository: (
      input: SourceControlCloneRepositoryInput,
      options?: SourceControlCloneOptions,
    ) => Effect.Effect<SourceControlCloneRepositoryResult, SourceControlRepositoryError>;
    /**
     * Removes what is left of staged clones into a destination, and nothing else. Refuses a
     * destination that then still holds files: they are not the clone's.
     */
    readonly discardClone: (
      destinationPath: string,
    ) => Effect.Effect<void, SourceControlRepositoryError>;
    readonly publishRepository: (
      input: SourceControlPublishRepositoryInput,
    ) => Effect.Effect<SourceControlPublishRepositoryResult, SourceControlRepositoryError>;
    readonly publishHost: (
      input: SourceControlPublishHostInput,
    ) => Effect.Effect<SourceControlPublishHostResult, SourceControlRepositoryError>;
  }
>()("t3/sourceControl/SourceControlRepositoryService") {}

export interface SourceControlPreparedClone {
  readonly destinationPath: string;
  readonly remoteUrl: string;
  readonly cloneUrl: string;
  readonly repository: SourceControlRepositoryInfo | null;
}

export interface SourceControlCloneOptions {
  readonly onProgress?: (line: GitCloneProgressLine) => Effect.Effect<void>;
  /** Overrides the default clone budget; `null` disables the deadline. */
  readonly timeoutMs?: number | null;
  /**
   * Runs when the clone is in its place, which an interruption can no longer undo.
   */
  readonly onPlaced?: Effect.Effect<void>;
}

const STAGING_PREFIX = ".t3-clone-";
// Older/mobile synchronous RPCs need deadlines; tracked clones use progress and Cancel instead.
const CLONE_TIMEOUT_MS = 120_000;
const CLONE_ENV = {
  // Force piped progress immediately; refuse credential prompts that would hang without a tty.
  GIT_PROGRESS_DELAY: "0",
  GIT_TERMINAL_PROMPT: "0",
  // English progress without overriding LC_CTYPE, which a global post-checkout hook inherits.
  LANGUAGE: "C",
} satisfies NodeJS.ProcessEnv;
const SSH_FALLBACK_ENV = {
  ...CLONE_ENV,
  // Refuse GUI askpass prompts during an automatic SSH fallback; ssh-agent still answers.
  SSH_ASKPASS: "",
  SSH_ASKPASS_REQUIRE: "never",
} satisfies NodeJS.ProcessEnv;
// Well inside the tracker's stall window, at about the pace git itself reports.
const LFS_DOWNLOAD_POLL_INTERVAL = Duration.seconds(2);

function mapRepositoryError(operation: string, provider: SourceControlProviderKind) {
  return Effect.mapError((cause: unknown) =>
    isSourceControlRepositoryError(cause)
      ? cause
      : new SourceControlRepositoryError({
          operation,
          provider,
          detail:
            (isSourceControlProviderError(cause)
              ? SourceControlProvider.userFacingSourceControlDetail(cause.cause)
              : undefined) ?? "The source control operation could not be completed.",
          cause,
        }),
  );
}

function toRepositoryInfo(
  provider: SourceControlProviderKind,
  urls: SourceControlRepositoryCloneUrls,
): SourceControlRepositoryInfo {
  return {
    provider,
    nameWithOwner: urls.nameWithOwner,
    url: urls.url,
    sshUrl: urls.sshUrl,
  };
}

// Redact credentials from client clone snapshots; git still receives the credentials.
function redactRemoteUrl(remoteUrl: string): string {
  try {
    const url = new URL(remoteUrl);
    // Clone URLs have no legitimate query; when one is present it is a token.
    if (url.username.length === 0 && url.password.length === 0 && url.search.length === 0) {
      return remoteUrl;
    }
    url.username = "";
    url.password = "";
    url.search = "";
    return url.toString();
  } catch {
    return remoteUrl;
  }
}

// Userinfo can contain @; remove through the last one before the host boundary.
const URL_WITH_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]+@/gi;
// Git leaves quotes inside query tokens unescaped; consume through the closing quote.
const QUOTED_URL_QUERY = /(['"])([a-z][a-z0-9+.-]*:\/\/[^\s?]*)\?.*\1(?=[\s:]|$)/gi;
const URL_QUERY = /\b([a-z][a-z0-9+.-]*:\/\/[^\s?]*)\?[^\s]*/gi;

function redactUrlCredentials(text: string): string {
  return text
    .replace(QUOTED_URL_QUERY, "$1$2$1")
    .replace(URL_QUERY, "$1")
    .replace(URL_WITH_USERINFO, "$1");
}

// The remote already exists after push failure; advise fixing access and pushing.
// Use fixed text and provider URLs because git stderr can expose credentials.
function publishPushFailureDetail(input: {
  readonly urls: SourceControlRepositoryCloneUrls;
  readonly remoteName: string;
  readonly remoteUrl: string;
  readonly reason: GitCommandFailureReason | undefined;
}): string {
  const created = `Created ${input.urls.nameWithOwner} and added it as remote "${input.remoteName}", but the push failed`;
  const switchToHttps = `git remote set-url ${input.remoteName} ${input.urls.url}`;
  const usesSsh = input.remoteUrl === input.urls.sshUrl;
  switch (input.reason) {
    case "authentication_failed":
      return usesSsh
        ? `${created} because SSH authentication was rejected. Add an SSH key to your account, or switch the remote to HTTPS with "${switchToHttps}", then push again.`
        : `${created} because Git could not authenticate. Check your Git credentials, then push again.`;
    case "host_key_unverified":
      return `${created} because the host's SSH key is not trusted yet. Verify it by connecting once with ssh, or switch the remote to HTTPS with "${switchToHttps}", then push again.`;
    default:
      return `${created}. Fix the problem, then push again.`;
  }
}

type CloneFallback =
  | { readonly protocol: "https"; readonly url: string }
  | { readonly protocol: "ssh"; readonly url: string };

/**
 * SSH rejection can be retried over HTTPS when the host's credential helper is available,
 * and a GitHub HTTPS authentication failure can be retried over SSH. Explicit protocol
 * requests and embedded URL credentials must not fall back; unknown URL shapes must not be guessed.
 */
function fallbackClone(
  input: SourceControlCloneRepositoryInput,
  prepared: SourceControlPreparedClone,
): CloneFallback | null {
  const protocol = cloneUrlProtocol(prepared.cloneUrl);
  if (protocol === "ssh") {
    if (input.protocol === "ssh") return null;
    const url =
      prepared.repository?.sshUrl === prepared.cloneUrl
        ? prepared.repository.url
        : cloneUrlForProtocol(prepared.cloneUrl, "https");
    return url === null || url === prepared.cloneUrl ? null : { protocol: "https", url };
  }
  if (
    protocol === "https" &&
    input.protocol !== "https" &&
    /^https:\/\//i.test(prepared.cloneUrl) &&
    prepared.remoteUrl === prepared.cloneUrl &&
    sourceControlDefinitions.recognizeRemote(prepared.cloneUrl)?.kind === "github"
  ) {
    const url = cloneUrlForProtocol(prepared.cloneUrl, "ssh");
    return url === null || url === prepared.cloneUrl ? null : { protocol: "ssh", url };
  }
  return null;
}

const isSshRejection = (error: SourceControlRepositoryError) =>
  isGitCommandError(error.cause) &&
  (error.cause.reason === "authentication_failed" || error.cause.reason === "host_key_unverified");

const isHttpsAuthRejection = (error: SourceControlRepositoryError) =>
  isGitCommandError(error.cause) && error.cause.reason === "authentication_failed";

function isRetryableFallbackError(
  fallback: CloneFallback,
  error: SourceControlRepositoryError,
): boolean {
  return fallback.protocol === "https" ? isSshRejection(error) : isHttpsAuthRejection(error);
}

function fallbackFailureDetail(
  fallback: CloneFallback,
  primaryError: SourceControlRepositoryError,
  fallbackError: SourceControlRepositoryError,
): string {
  if (fallback.protocol === "https") {
    return `${primaryError.detail} Cloning over HTTPS instead also failed: ${fallbackError.detail}`;
  }
  const primaryDetail = /[.!?]$/.test(primaryError.detail)
    ? primaryError.detail
    : `${primaryError.detail}.`;
  const sshDetail = /[.!?]$/.test(fallbackError.detail)
    ? fallbackError.detail
    : `${fallbackError.detail}.`;
  return `${primaryDetail} Cloning over SSH instead also failed: ${sshDetail} Run \`gh auth setup-git\` on the server or add an SSH key to your GitHub account, then retry.`;
}

function selectRemoteUrl(
  urls: SourceControlRepositoryCloneUrls,
  protocol: SourceControlCloneProtocol | undefined,
): string {
  switch (protocol ?? "auto") {
    case "https":
      return urls.url;
    case "ssh":
    case "auto":
      return urls.sshUrl;
  }
}

/** @public */
export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  /** Staging folders that would not go when their clone ended, with their destinations. */
  const stagingFolders = new Map<string, string>();
  const providers = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;

  const ensureConcreteProvider = (input: {
    readonly operation: string;
    readonly provider: SourceControlProviderKind;
  }) => {
    if (input.provider !== "unknown") {
      return Effect.succeed(input.provider);
    }

    return Effect.fail(
      new SourceControlRepositoryError({
        operation: input.operation,
        provider: input.provider,
        detail: "Choose a source control provider before continuing.",
      }),
    );
  };

  const lookupRepository = Effect.fn("SourceControlRepositoryService.lookupRepository")(
    function* (input: SourceControlRepositoryLookupInput) {
      const providerKind = yield* ensureConcreteProvider({
        operation: "lookupRepository",
        provider: input.provider,
      });
      const provider = yield* providers.get(providerKind);
      const urls = yield* provider.getRepositoryCloneUrls({
        cwd: input.cwd ?? config.cwd,
        repository: input.repository.trim(),
      });
      return toRepositoryInfo(providerKind, urls);
    },
    // Someone adding or cloning a repository is waiting, so a background rate-limit pause must not
    // refuse the lookup.
    Effect.provideService(SourceControlRateLimit.Interactive, true),
  );

  const normalizeDestinationPath = Effect.fn("SourceControlRepositoryService.normalizeDestination")(
    function* (destinationPath: string) {
      const trimmed = destinationPath.trim();
      if (trimmed.length === 0) {
        return yield* new SourceControlRepositoryError({
          operation: "cloneRepository",
          provider: SourceControlProviderKind.make("unknown"),
          detail: "Choose a destination path before cloning.",
        });
      }

      return path.resolve(expandHomePath(trimmed, yield* HostProcess.HomeDirectory));
    },
  );

  const prepareDestination = Effect.fn("SourceControlRepositoryService.prepareDestination")(
    function* (destinationPath: string) {
      const normalizedDestination = yield* normalizeDestinationPath(destinationPath);
      if (yield* fileSystem.exists(normalizedDestination)) {
        const entries = yield* fileSystem
          .readDirectory(normalizedDestination, { recursive: false })
          .pipe(
            Effect.mapError(
              (cause) =>
                new SourceControlRepositoryError({
                  operation: "cloneRepository",
                  provider: SourceControlProviderKind.make("unknown"),
                  detail: "Destination path already exists and is not a directory.",
                  cause,
                }),
            ),
          );
        if (entries.length > 0) {
          return yield* new SourceControlRepositoryError({
            operation: "cloneRepository",
            provider: SourceControlProviderKind.make("unknown"),
            detail: "Destination path already exists and is not empty.",
          });
        }
      } else {
        // Skip existing parents: recursive mkdir on a Windows drive root fails with EPERM.
        const parentPath = path.dirname(normalizedDestination);
        if (!(yield* fileSystem.exists(parentPath))) {
          yield* fileSystem.makeDirectory(parentPath, { recursive: true });
        }
      }

      return {
        destinationPath: normalizedDestination,
        parentPath: path.dirname(normalizedDestination),
        directoryName: path.basename(normalizedDestination),
      };
    },
  );

  const cloneFailure = (detail: string) =>
    Effect.mapError((cause: unknown) =>
      isSourceControlRepositoryError(cause)
        ? cause
        : new SourceControlRepositoryError({
            operation: "cloneRepository",
            provider: SourceControlProviderKind.make("unknown"),
            detail,
            cause,
          }),
    );

  const cannotStage = (why: string, instead: string, cause?: unknown) =>
    new SourceControlRepositoryError({
      operation: "cloneRepository",
      provider: SourceControlProviderKind.make("unknown"),
      detail: `This folder can't be cloned into without putting files saved there at risk. ${why} ${instead}`,
      ...(cause === undefined ? {} : { cause }),
    });

  /**
   * Where a clone can be made apart from the user's folder and then renamed over it. There is no
   * other way to make one: Git's own clean-up of a failure empties the folder it was given.
   */
  const besideDestination = Effect.fnUntraced(function* (destination: string) {
    const exists = yield* fileSystem.exists(destination);
    const target = exists
      ? yield* fileSystem.realPath(destination)
      : path.join(
          yield* fileSystem.realPath(path.dirname(destination)),
          path.basename(destination),
        );
    const parent = path.dirname(target);
    const instead = exists
      ? "Choose another location, such as a new folder inside it."
      : "Choose another location.";
    if (!exists && (yield* fileSystem.readLink(destination).pipe(Effect.isSuccess))) {
      return yield* cannotStage("It is a link that leads nowhere.", instead);
    }
    if (exists) {
      const disks = yield* Effect.all([fileSystem.stat(target), fileSystem.stat(parent)]);
      if (parent === target || disks[0].dev !== disks[1].dev) {
        return yield* cannotStage("It is a disk of its own.", instead);
      }
    }
    yield* fileSystem
      .access(parent, { writable: true })
      .pipe(
        Effect.mapError((cause) =>
          cannotStage("Its parent folder can't be written to.", instead, cause),
        ),
      );
    return { target, parent, instead };
  }, cloneFailure("The destination folder could not be inspected."));

  const prepareClone = Effect.fn("SourceControlRepositoryService.prepareClone")(function* (
    input: SourceControlCloneRepositoryInput,
  ) {
    const preparedDestination = yield* prepareDestination(input.destinationPath);
    // Said while another location can still be chosen, before anything is looked up or made.
    yield* besideDestination(preparedDestination.destinationPath);
    let repository: SourceControlRepositoryInfo | null = null;
    let remoteUrl = input.remoteUrl?.trim() ?? null;
    let provider: SourceControlProviderKind =
      input.provider ?? SourceControlProviderKind.make("unknown");

    if (input.provider && input.repository) {
      repository = yield* lookupRepository({
        provider: input.provider,
        repository: input.repository,
        cwd: preparedDestination.parentPath,
      });
      remoteUrl = selectRemoteUrl(repository, input.protocol);
      provider = input.provider;
    }

    if (!remoteUrl) {
      return yield* new SourceControlRepositoryError({
        operation: "cloneRepository",
        provider,
        detail: "Enter a repository path or clone URL before cloning.",
      });
    }

    return {
      destinationPath: preparedDestination.destinationPath,
      remoteUrl: redactRemoteUrl(remoteUrl),
      cloneUrl: remoteUrl,
      repository,
    } satisfies SourceControlPreparedClone;
  });

  // Git and git-lfs print nothing while one object downloads, so a healthy transfer reads as a
  // stall. Its partial files growing are the only sign of life a plain clone gives.
  const watchLfsDownload = (
    destinationPath: string,
    onChange: (partialBytes: number) => Effect.Effect<void>,
  ) => {
    const incomplete = path.join(destinationPath, ".git", "lfs", "incomplete");
    const partialBytes = fileSystem.readDirectory(incomplete).pipe(
      Effect.flatMap(
        Effect.forEach((name) =>
          fileSystem
            .stat(path.join(incomplete, name))
            .pipe(Effect.map((info) => Number(info.size))),
        ),
      ),
      Effect.map((sizes) => sizes.reduce((total, size) => total + size, 0)),
      // No directory means no LFS download; a part that landed mid-read counts on the next poll.
      Effect.orElseSucceed(() => 0),
    );
    return Effect.gen(function* () {
      let previous = 0;
      while (true) {
        yield* Effect.sleep(LFS_DOWNLOAD_POLL_INTERVAL);
        const current = yield* partialBytes;
        if (current > 0 && current !== previous) yield* onChange(current);
        previous = current;
      }
    });
  };

  const runClone = Effect.fn("SourceControlRepositoryService.runClone")(function* (
    input: SourceControlCloneRepositoryInput,
    destinationPath: string,
    cloneUrl: string,
    options?: SourceControlCloneOptions,
    env: NodeJS.ProcessEnv = CLONE_ENV,
  ) {
    // Beside the folder asked for, wherever the clone is made: a relative URL is read from here.
    const cwd = path.dirname(yield* normalizeDestinationPath(input.destinationPath));
    const onProgress = options?.onProgress;
    // Git mixes progress and diagnostics on stderr; retain non-progress tail lines for failure details.
    const stderrTail: Array<string> = [];
    let filterPercent: number | null = null;
    const onStderrLine = (line: string) => {
      const parsed = parseGitCloneProgressLine(line);
      if (parsed && isGitFilterProgressLine(line)) filterPercent = parsed.percent;
      if (parsed) return onProgress ? onProgress(parsed) : Effect.void;
      return Effect.sync(() => {
        const trimmed = line.trim();
        if (trimmed.length === 0 || trimmed.startsWith("Cloning into")) return;
        // Git's advice for a failed checkout is about a staging folder that is removed.
        if (/^(?:You can inspect what was checked out|and retry with) /.test(trimmed)) return;
        // Git echoes the remote in some failures; the tail becomes user-facing text.
        stderrTail.push(redactUrlCredentials(trimmed));
        if (stderrTail.length > 4) stderrTail.shift();
      });
    };
    // Git misreads @ in a pathless URL's query as userinfo and echoes its suffix as the host.
    const normalizedCloneUrl = cloneUrl.replace(/^([a-z][a-z0-9+.-]*:\/\/[^/?#]+)\?/i, "$1/?");
    const provider = input.provider ?? SourceControlProviderKind.make("unknown");
    const timeoutMs = options?.timeoutMs === undefined ? CLONE_TIMEOUT_MS : options.timeoutMs;
    const clone = git
      .execute({
        operation: "SourceControlRepositoryService.cloneRepository",
        cwd,
        args: ["clone", "--progress", "--", normalizedCloneUrl, destinationPath],
        // The deadline is applied below so a timeout is reported as one, not as git's last line.
        timeoutMs: null,
        // Buffered output is unused and progress can be huge; cap it while retaining line callbacks.
        maxOutputBytes: 256 * 1024,
        appendTruncationMarker: true,
        keepLineCallbacksAfterTruncation: true,
        env,
        progress: { onStderrLine },
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SourceControlRepositoryError({
              operation: "cloneRepository",
              provider,
              detail:
                stderrTail.length > 0
                  ? stderrTail.join(" ")
                  : "The repository could not be cloned.",
              cause,
            }),
        ),
      );
    const watchedClone = onProgress
      ? clone.pipe(
          Effect.raceFirst(
            watchLfsDownload(destinationPath, (partialBytes) =>
              onProgress(gitLfsDownloadProgressLine(partialBytes, filterPercent)),
            ),
          ),
        )
      : clone;
    if (timeoutMs === null) return yield* watchedClone;
    // Interrupting the clone closes the scope that owns git, which kills it.
    return yield* watchedClone.pipe(
      Effect.timeoutOrElse({
        duration: timeoutMs,
        orElse: () =>
          Effect.fail(
            new SourceControlRepositoryError({
              operation: "cloneRepository",
              provider,
              detail: `The clone timed out after ${Duration.format(Duration.millis(timeoutMs))}.`,
            }),
          ),
      }),
    );
  });

  const destinationNotEmpty = () =>
    new SourceControlRepositoryError({
      operation: "cloneRepository",
      provider: SourceControlProviderKind.make("unknown"),
      detail:
        "The destination has files that are not from the clone. Move them somewhere else, then retry.",
    });

  const removeStaging = (staging: string) =>
    fileSystem.remove(staging, { recursive: true, force: true }).pipe(
      // Interrupted git may still be closing files.
      Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 5 }),
      Effect.tap(() => Effect.sync(() => stagingFolders.delete(staging))),
    );

  /**
   * Puts a whole clone where the destination's empty folder is, in one step that the system refuses
   * if the folder holds anything: no file can slip in between a look and an act.
   */
  const placeClone = Effect.fnUntraced(function* (
    cloned: string,
    destination: string,
    target: string,
  ) {
    // The path can lead somewhere else by now, or be a link that leads nowhere.
    const leadsTo = yield* fileSystem.realPath(destination).pipe(
      Effect.catch(() =>
        fileSystem.readLink(destination).pipe(
          Effect.as(null),
          Effect.catch(() =>
            fileSystem
              .realPath(path.dirname(destination))
              .pipe(Effect.map((parent) => path.join(parent, path.basename(destination)))),
          ),
        ),
      ),
      Effect.orElseSucceed(() => null),
    );
    if (leadsTo !== target) return yield* destinationNotEmpty();
    // The folder's own permissions, which may be shared with others, carry over. Until the clone is
    // in place its owner keeps full access, or a clone that is refused could not be removed.
    const mode = yield* fileSystem.stat(target).pipe(
      Effect.map((info) => (info.type === "Directory" ? info.mode & 0o7777 : null)),
      Effect.orElseSucceed(() => null),
    );
    if (mode !== null) yield* fileSystem.chmod(cloned, mode | 0o700).pipe(Effect.ignore);
    const orNotEmpty = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.catch((cause) =>
          fileSystem.readDirectory(target).pipe(
            Effect.map((entries) => entries.length === 0),
            // Not a folder any more, or gone.
            Effect.catch(() => fileSystem.exists(target).pipe(Effect.map((exists) => !exists))),
            Effect.orElseSucceed(() => false),
            Effect.flatMap((empty): Effect.Effect<never, E | SourceControlRepositoryError> =>
              Effect.fail(empty ? cause : destinationNotEmpty()),
            ),
          ),
        ),
      );
    const place = fileSystem.rename(cloned, target);
    if ((yield* HostProcess.Platform) === "win32") {
      // Windows renames over no folder, even an empty one. Its rmdir, too, refuses one that holds anything.
      yield* Effect.tryPromise({
        try: () => NodeFSP.rmdir(target),
        catch: (cause) =>
          PlatformError.systemError({
            _tag: "Unknown",
            module: "FileSystem",
            method: "rmdir",
            pathOrDescriptor: target,
            cause,
          }),
      }).pipe(
        Effect.catch((error) =>
          fileSystem
            .exists(target)
            .pipe(Effect.flatMap((there) => (there ? Effect.fail(error) : Effect.void))),
        ),
        Effect.andThen(place),
        Effect.tapError(() =>
          mode === null ? Effect.void : fileSystem.makeDirectory(target).pipe(Effect.ignore),
        ),
        orNotEmpty,
        // Something may hold the folder open for a moment.
        Effect.retry({
          schedule: Schedule.spaced("200 millis"),
          times: 5,
          while: (error) => !isSourceControlRepositoryError(error),
        }),
      );
    } else yield* place.pipe(orNotEmpty);
    if (mode !== null && (mode | 0o700) !== mode) {
      yield* fileSystem.chmod(target, mode).pipe(Effect.ignore);
    }
  });

  const cloneInto = (
    input: SourceControlCloneRepositoryInput,
    prepared: SourceControlPreparedClone,
    destinationPath: string,
    options?: SourceControlCloneOptions,
  ) => {
    const fallback = fallbackClone(input, prepared);
    const primary = runClone(input, destinationPath, prepared.cloneUrl, options).pipe(
      Effect.as(prepared.remoteUrl),
    );
    return fallback === null
      ? primary
      : primary.pipe(
          Effect.catchIf(
            (error) => isRetryableFallbackError(fallback, error),
            (primaryError) =>
              runClone(
                input,
                destinationPath,
                fallback.url,
                options,
                fallback.protocol === "ssh" ? SSH_FALLBACK_ENV : CLONE_ENV,
              ).pipe(
                Effect.as(redactRemoteUrl(fallback.url)),
                Effect.mapError(
                  (fallbackError) =>
                    new SourceControlRepositoryError({
                      operation: "cloneRepository",
                      provider: primaryError.provider,
                      detail: fallbackFailureDetail(fallback, primaryError, fallbackError),
                      cause: fallbackError.cause,
                    }),
                ),
              ),
          ),
        );
  };

  const stagedClone = (
    input: SourceControlCloneRepositoryInput,
    prepared: SourceControlPreparedClone,
    options?: SourceControlCloneOptions,
  ) => {
    const destination = prepared.destinationPath;
    return Effect.acquireUseRelease(
      Effect.gen(function* () {
        const { target, parent, instead } = yield* besideDestination(destination);
        const staging = path.join(parent, `${STAGING_PREFIX}${yield* random.uuidV4()}`);
        yield* fileSystem
          .makeDirectory(staging)
          .pipe(
            Effect.mapError((cause) =>
              cannotStage("Its parent folder can't be written to.", instead, cause),
            ),
          );
        return { staging, target };
      }),
      ({ staging, target }) =>
        Effect.gen(function* () {
          const cloned = path.join(staging, path.basename(destination));
          const remoteUrl = yield* cloneInto(input, prepared, cloned, options);
          yield* Effect.uninterruptible(
            placeClone(cloned, destination, target).pipe(
              cloneFailure("The clone could not be moved into its folder."),
              // A ref list read while the clone ran saw an unborn HEAD and no refs.
              Effect.andThen(git.invalidateRefs(destination)),
              Effect.andThen(options?.onPlaced ?? Effect.void),
            ),
          );
          return remoteUrl;
        }),
      // A folder that will not go is tried again by discardClone, which must not find one still in use.
      ({ staging }) =>
        removeStaging(staging).pipe(
          Effect.tapError(() => Effect.sync(() => stagingFolders.set(staging, destination))),
          Effect.ignore({ log: true }),
        ),
    );
  };

  const cloneRepository = Effect.fn("SourceControlRepositoryService.cloneRepository")(function* (
    input: SourceControlCloneRepositoryInput,
    options?: SourceControlCloneOptions,
  ) {
    const prepared = yield* prepareClone(input);
    const remoteUrl = yield* stagedClone(input, prepared, options);

    return {
      cwd: prepared.destinationPath,
      remoteUrl,
      repository: prepared.repository,
    };
  });

  const discardClone = Effect.fn("SourceControlRepositoryService.discardClone")(function* (
    destinationPath: string,
  ) {
    const normalized = yield* normalizeDestinationPath(destinationPath);
    const failed = (detail: string) =>
      Effect.mapError(
        (cause: unknown) =>
          new SourceControlRepositoryError({
            operation: "discardClone",
            provider: SourceControlProviderKind.make("unknown"),
            detail,
            cause,
          }),
      );
    yield* Effect.forEach(
      [...stagingFolders].filter(([, destination]) => destination === normalized),
      ([staging]) => removeStaging(staging),
      { discard: true },
    ).pipe(failed("The partial clone could not be removed."));
    // A missing destination holds nothing; other read failures must refuse.
    const entries = yield* fileSystem.readDirectory(normalized).pipe(
      Effect.catchIf(
        (cause) => cause.reason._tag === "NotFound",
        () => Effect.succeed<ReadonlyArray<string>>([]),
      ),
      failed("The clone destination could not be inspected."),
    );
    // A .git among them proves nothing: it can be a checkout the user put there.
    if (entries.length > 0) return yield* destinationNotEmpty();
    yield* fileSystem
      .makeDirectory(normalized, { recursive: true })
      .pipe(failed("The clone destination could not be created."));
  });

  const publishRepository = Effect.fn("SourceControlRepositoryService.publishRepository")(
    function* (input: SourceControlPublishRepositoryInput) {
      const providerKind = yield* ensureConcreteProvider({
        operation: "publishRepository",
        provider: input.provider,
      });
      const provider = yield* providers.get(providerKind);
      const urls = yield* provider.createRepository({
        cwd: input.cwd,
        repository: input.repository.trim(),
        visibility: input.visibility,
        ...(input.expectedHost ? { expectedHost: input.expectedHost } : {}),
      });
      const remoteUrl = selectRemoteUrl(urls, input.protocol);
      const remoteName = yield* git.ensureRemote({
        cwd: input.cwd,
        preferredName: input.remoteName?.trim() || "origin",
        url: remoteUrl,
      });

      // Empty repos cannot push HEAD; report partial success because the remote already exists.
      const hasCommits = yield* git
        .execute({
          operation: "SourceControlRepositoryService.publishRepository.headCheck",
          cwd: input.cwd,
          args: ["rev-parse", "--verify", "HEAD"],
        })
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
      if (!hasCommits) {
        const details = yield* git.statusDetails(input.cwd).pipe(Effect.orElseSucceed(() => null));
        return {
          repository: toRepositoryInfo(providerKind, urls),
          remoteName,
          remoteUrl,
          branch: details?.branch ?? "main",
          status: "remote_added" as const,
        };
      }

      const push = (pushUrl: string) =>
        git.pushCurrentBranch(input.cwd, null, { remoteName }).pipe(
          Effect.map((result) => ({ branch: result.branch, remoteUrl: pushUrl })),
          Effect.mapError(
            (cause) =>
              new SourceControlRepositoryError({
                operation: "publishRepository",
                provider: providerKind,
                detail: publishPushFailureDetail({
                  urls,
                  remoteName,
                  remoteUrl: pushUrl,
                  reason: cause.reason,
                }),
                cause,
              }),
          ),
        );

      // Like clone, an auto-selected SSH remote switches to HTTPS when SSH is refused;
      // otherwise the remote keeps failing every later fetch and push.
      const canSwitchToHttps = input.protocol !== "ssh" && remoteUrl === urls.sshUrl;
      const pushed = yield* push(remoteUrl).pipe(
        Effect.catchIf(
          (error) => canSwitchToHttps && isSshRejection(error),
          (sshError) =>
            git
              .execute({
                operation: "SourceControlRepositoryService.publishRepository.switchToHttps",
                cwd: input.cwd,
                args: ["remote", "set-url", remoteName, urls.url],
              })
              .pipe(
                Effect.mapError(() => sshError),
                Effect.andThen(push(urls.url)),
              ),
        ),
      );

      return {
        repository: toRepositoryInfo(providerKind, urls),
        remoteName,
        remoteUrl: pushed.remoteUrl,
        branch: pushed.branch,
        status: "pushed" as const,
      };
    },
  );

  const publishHost = Effect.fn("SourceControlRepositoryService.publishHost")(function* (
    input: SourceControlPublishHostInput,
  ) {
    const provider = yield* providers.get(input.provider);
    return { host: provider.publishHost ? yield* provider.publishHost({ cwd: input.cwd }) : null };
  });

  // Forwarders retain the underlying operation spans.
  return SourceControlRepositoryService.of({
    lookupRepository: Effect.fnUntraced(function* (input) {
      return yield* lookupRepository(input).pipe(
        mapRepositoryError("lookupRepository", input.provider),
      );
    }),
    prepareClone: Effect.fnUntraced(function* (input) {
      return yield* prepareClone(input).pipe(
        mapRepositoryError(
          "cloneRepository",
          input.provider ?? SourceControlProviderKind.make("unknown"),
        ),
      );
    }),
    cloneRepository: Effect.fnUntraced(function* (input, options) {
      return yield* cloneRepository(input, options).pipe(
        mapRepositoryError(
          "cloneRepository",
          input.provider ?? SourceControlProviderKind.make("unknown"),
        ),
      );
    }),
    discardClone: Effect.fnUntraced(function* (destinationPath) {
      return yield* discardClone(destinationPath).pipe(
        mapRepositoryError("discardClone", SourceControlProviderKind.make("unknown")),
      );
    }),
    publishRepository: Effect.fnUntraced(function* (input) {
      return yield* publishRepository(input).pipe(
        mapRepositoryError("publishRepository", input.provider),
      );
    }),
    publishHost: Effect.fnUntraced(function* (input) {
      return yield* publishHost(input).pipe(mapRepositoryError("publishHost", input.provider));
    }),
  });
});

export const layer = Layer.effect(SourceControlRepositoryService, make);
