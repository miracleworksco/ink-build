import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { HistoryIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "../components/ui/button";
import { DialogFooter, DialogPanel } from "../components/ui/dialog";
import { Radio, RadioGroup } from "../components/ui/radio-group";
import { Spinner } from "../components/ui/spinner";
import { useClientSettings } from "../hooks/useSettings";
import { formatFullTimestamp } from "../timestampFormat";
import { formatInkError } from "./inkUtil";
import type { SyncStatus } from "./projectSyncApi";
import type { ProjectSync } from "./useInkProjectSync";
import { useInkProjectOpener } from "./useInkProjectsHome";

export function SyncFiles({
  label,
  files,
  removed,
}: {
  label: string;
  files: string[] | undefined;
  removed?: string[] | undefined;
}) {
  const gt = useGT();
  if (!files?.length) return null;
  const deletions = new Set(removed);
  return (
    <section className="space-y-1">
      <h3 className="font-medium">
        {label} <span className="text-xs tabular-nums text-muted-foreground">({files.length})</span>
      </h3>
      <ul
        tabIndex={0}
        aria-label={label}
        className="max-h-32 space-y-0.5 overflow-auto rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        {files.map((path) => (
          <li key={path} className="flex items-baseline justify-between gap-2">
            <bdi>{path}</bdi>
            {deletions.has(path) && (
              <span className="shrink-0 text-destructive-foreground">{gt`Removed`}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

type SyncPage =
  | { kind: "disconnect"; pending?: SyncStatus }
  | { kind: "history"; offset: number; snapshot: SyncStatus }
  | { kind: "copy"; path: string };

export function LinkedProject({
  sync,
  status,
  host,
  close,
  signIn,
}: {
  sync: ProjectSync;
  status: SyncStatus;
  host: EnvironmentId;
  close: () => void;
  signIn: ReactNode;
}) {
  const gt = useGT();
  const [page, setPage] = useState<SyncPage | null>(null);
  const { run, operation, busy, writing } = sync;
  const showHistory = async (offset: number) => {
    const snapshot = await run({ action: "history", offset });
    if (snapshot?.history) setPage({ kind: "history", offset, snapshot });
  };
  const disconnect = async (review?: string) => {
    const next = await run({ action: "disconnect", ...(review && { review }) });
    if (next?.linked) setPage({ kind: "disconnect", pending: next });
    else if (next) close();
  };
  const saved = (next: SyncStatus | null) => {
    if (next?.copyPath) setPage({ kind: "copy", path: next.copyPath });
    else if (next?.state === "saved") close();
  };
  const back = () => {
    sync.dismiss();
    setPage(null);
  };
  if (page?.kind === "history") {
    return (
      <SaveHistory
        key={`${page.offset}:${page.snapshot.cloudSave ?? page.snapshot.save}`}
        page={page}
        sync={sync}
        status={status}
        showHistory={showHistory}
        back={back}
        close={close}
      />
    );
  }
  if (page?.kind === "disconnect") {
    return (
      <>
        <DialogPanel>
          <h3 className="font-medium">{gt`Disconnect this folder?`}</h3>
          <p>{gt`This folder and its cloud history will stay in place. Unsent changes will stay on this machine and won’t sync.`}</p>
          {page.pending?.message && <p role="alert">{page.pending.message}</p>}
          <SyncFiles
            label={gt`Unsent changes`}
            files={page.pending?.localChanges ?? status.localChanges}
          />
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={writing} onClick={back}>{gt`Cancel`}</Button>
          <Button
            size="multiline"
            disabled={busy}
            onClick={() => void disconnect(page.pending?.review)}
          >
            {writing && <Spinner size="xs" />}
            {page.pending?.review ? gt`Disconnect anyway` : gt`Disconnect folder`}
          </Button>
        </DialogFooter>
      </>
    );
  }
  if (page?.kind === "copy") return <LocalCopy path={page.path} host={host} close={close} />;

  const reviewing = status.state === "review" && status.review && sync.canConnect;
  return (
    <>
      <DialogPanel>
        {status.save !== undefined && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium tabular-nums">{gt`Private save ${{ save: status.save }}`}</span>
            {sync.canConnect && (
              <Button
                variant="outline"
                size="sm-multiline"
                disabled={busy}
                onClick={() => void showHistory(0)}
              >
                {operation === "history" ? <Spinner size="xs" /> : <HistoryIcon aria-hidden />}
                {gt`Save history`}
              </Button>
            )}
          </div>
        )}
        {status.message && <p role="status">{status.message}</p>}
        {signIn ||
          (reviewing ? (
            <ReviewChanges key={status.review} status={status} sync={sync} saved={saved} />
          ) : (
            <>
              <SyncFiles label={gt`Local changes`} files={status.localChanges} />
              <SyncFiles label={gt`Excluded from sync`} files={status.excluded} />
              <SyncFiles label={gt`Only in Ink Cloud`} files={status.cloudOnly} />
            </>
          ))}
      </DialogPanel>
      <DialogFooter>
        <Button
          variant="ghost-muted"
          disabled={writing || operation === "history"}
          onClick={() => setPage({ kind: "disconnect" })}
        >
          {gt`Disconnect`}
        </Button>
        {sync.canConnect && !reviewing && (
          <Button disabled={busy} onClick={() => void run({ action: "save" }).then(saved)}>
            {operation === "save" && <Spinner size="xs" />}
            {gt`Save now`}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

function ReviewChanges({
  status,
  sync,
  saved,
}: {
  status: SyncStatus;
  sync: ProjectSync;
  saved: (next: SyncStatus | null) => void;
}) {
  const gt = useGT();
  const [choice, setChoice] = useState<"copy" | "reapply" | null>(null);
  return (
    <>
      <SyncFiles
        label={gt`Local changes`}
        files={status.localChanges}
        removed={status.localRemoved}
      />
      <SyncFiles
        label={
          status.cloudSave ? gt`Changes in save ${{ save: status.cloudSave }}` : gt`Cloud changes`
        }
        files={status.cloudChanges}
        removed={status.cloudRemoved}
      />
      <RadioGroup
        value={choice}
        disabled={sync.writing || sync.operation === "history"}
        aria-label={gt`Review changes`}
        onValueChange={(option) => setChoice(option === "copy" ? "copy" : "reapply")}
      >
        <label className="flex cursor-pointer items-start gap-2.5">
          <Radio value="copy" className="mt-0.5" />
          <span>
            <span className="block font-medium">{gt`Save a local copy`}</span>
            <span className="text-xs text-muted-foreground">
              {gt`Keep your design files in a separate project, then update this folder to the latest cloud save.`}
            </span>
          </span>
        </label>
        <label className="flex cursor-pointer items-start gap-2.5">
          <Radio value="reapply" className="mt-0.5" />
          <span>
            <span className="block font-medium">{gt`Reapply my changes`}</span>
            <span className="text-xs text-muted-foreground">
              {gt`Apply the listed local edits and deletions over the latest save. Your changes win on matching files. Other cloud changes stay.`}
            </span>
          </span>
        </label>
      </RadioGroup>
      <Button
        size="multiline"
        disabled={sync.busy || !choice || !!sync.offline}
        onClick={() =>
          void sync.run({ action: "resolve", choice, review: status.review }).then(saved)
        }
      >
        {sync.operation === "resolve" && <Spinner size="xs" />}
        {gt`Confirm choice`}
      </Button>
    </>
  );
}

function SaveHistory({
  page,
  sync,
  status,
  showHistory,
  back,
  close,
}: {
  page: Extract<SyncPage, { kind: "history" }>;
  sync: ProjectSync;
  status: SyncStatus;
  showHistory: (offset: number) => Promise<void>;
  back: () => void;
  close: () => void;
}) {
  const gt = useGT();
  const format = useClientSettings((settings) => settings.timestampFormat);
  const [restore, setRestore] = useState<number | null>(null);
  const { snapshot, offset } = page;
  const rows = snapshot.history ?? [];
  // Another tab can relink the same folder to a different project at the very same save number.
  const { installationId, accountId, projectId } = snapshot;
  const expectedSave = snapshot.cloudSave ?? snapshot.save;
  const current =
    installationId &&
    installationId === status.installationId &&
    accountId &&
    accountId === status.accountId &&
    projectId &&
    projectId === status.projectId &&
    expectedSave !== undefined &&
    expectedSave === (status.cloudSave ?? status.save);
  const clean =
    current && expectedSave === status.save && status.state === "saved" && !sync.offline;
  const confirm = async () => {
    if (!clean || restore === null) return;
    const next = await sync.run({
      action: "restore",
      installationId,
      accountId,
      projectId,
      save: restore,
      expectedSave,
    });
    if (next?.state === "saved") close();
    else if (next) back();
  };
  if (restore !== null && clean) {
    return (
      <>
        <DialogPanel>
          <h3 className="font-medium">{gt`Restore save ${{ save: restore }}?`}</h3>
          <p>{gt`This replaces the design files in this folder and creates a new private save. Later saves stay in history. Published releases won’t change.`}</p>
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="ghost"
            disabled={sync.writing}
            onClick={() => setRestore(null)}
          >{gt`Cancel`}</Button>
          <Button size="multiline" disabled={sync.busy} onClick={() => void confirm()}>
            {sync.writing && <Spinner size="xs" />}
            {gt`Confirm restore`}
          </Button>
        </DialogFooter>
      </>
    );
  }
  return (
    <>
      <DialogPanel>
        <h3 className="font-medium">{gt`Save history`}</h3>
        {!clean && (
          <p role="status">
            {current
              ? gt`Finish syncing this folder before restoring a save.`
              : gt`The latest save changed. Refresh history before restoring.`}
          </p>
        )}
        <ol className="divide-y">
          {rows.map(({ n, at, message }) => (
            <li key={n} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <div className="min-w-0 flex-1 basis-40">
                <div className="font-medium tabular-nums">{gt`Save ${{ number: n }}`}</div>
                {message && <p>{message}</p>}
                <time dateTime={at} className="text-xs tabular-nums text-muted-foreground">
                  {formatFullTimestamp(at, format)}
                </time>
              </div>
              {n !== expectedSave && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!clean || sync.operation === "history"}
                  aria-label={gt`Restore save ${{ number: n }}`}
                  onClick={() => setRestore(n)}
                >
                  {gt`Restore`}
                </Button>
              )}
            </li>
          ))}
        </ol>
        {rows.length === 0 && <p>{gt`No saves yet.`}</p>}
        <div className="flex flex-wrap gap-2 empty:hidden">
          {offset > 0 && (
            <Button
              variant="outline"
              size="sm-multiline"
              disabled={sync.busy}
              onClick={() => void showHistory(Math.max(0, offset - 50))}
            >
              {gt`Newer saves`}
            </Button>
          )}
          {offset + rows.length < (snapshot.total ?? 0) && (
            <Button
              variant="outline"
              size="sm-multiline"
              disabled={sync.busy}
              onClick={() => void showHistory(offset + rows.length)}
            >
              {gt`Older saves`}
            </Button>
          )}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost" disabled={sync.writing} onClick={back}>{gt`Back`}</Button>
        <Button
          variant="outline"
          size="multiline"
          disabled={sync.busy}
          onClick={() => void showHistory(0)}
        >
          {sync.operation === "history" && <Spinner size="xs" />}
          {gt`Refresh history`}
        </Button>
      </DialogFooter>
    </>
  );
}

function LocalCopy({
  path,
  host,
  close,
}: {
  path: string;
  host: EnvironmentId;
  close: () => void;
}) {
  const gt = useGT();
  const { openFolder, canOpenFolder } = useInkProjectOpener(host);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = async () => {
    setBusy(true);
    try {
      await openFolder({ path, title: path.split(/[\\/]/).at(-1) || path });
      close();
    } catch (cause) {
      setError(formatInkError(cause));
      setBusy(false);
    }
  };
  return (
    <>
      <DialogPanel>
        <p role="status">{gt`Your local copy is in ${{ path }}.`}</p>
        {error && <p role="alert">{error}</p>}
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={close}>{gt`Done`}</Button>
        <Button
          disabled={busy || !canOpenFolder}
          onClick={() => void open()}
        >{gt`Open copy`}</Button>
      </DialogFooter>
    </>
  );
}
