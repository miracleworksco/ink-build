import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { CloudDownloadIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { useInkAccount } from "../cloud/inkAccount";
import { hasInkAccountConfig } from "../cloud/publicConfig";
import { useInkSignIn } from "../components/account/useInkSignIn";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Radio, RadioGroup } from "../components/ui/radio-group";
import { Spinner } from "../components/ui/spinner";
import { useStableCallback } from "../hooks/useStableCallback";
import { inkApiTarget } from "./inkApi";
import { SyncFiles } from "./InkSyncDetails";
import {
  syncRequest,
  type CloudFolder,
  type CloudList,
  type CloudPreview,
  type SyncProject,
} from "./projectSyncApi";
import { openCloudProject, useInkHomeCloud, type InkFolderRequest } from "./useInkProjectsHome";

interface Destination {
  readonly environmentId: EnvironmentId | null;
  readonly requestHost: EnvironmentId | null;
  readonly machine: string | undefined;
  readonly onOpen: (folder: InkFolderRequest) => Promise<void>;
}

/** Only the selected machine knows whether it can open private projects. */
export function InkOpenCloudDialog({
  disabled,
  ...destination
}: Destination & { disabled: boolean }) {
  const access = useInkHomeCloud(destination.requestHost);
  const { isLoaded, isSignedIn, userId } = useInkAccount();
  const [open, setOpen] = useState(false);
  if (!access || (access === "account" && !hasInkAccountConfig())) return null;
  return (
    <>
      <Button
        size="sm-multiline"
        variant="outline"
        className="max-w-full"
        aria-haspopup="dialog"
        disabled={disabled || (access === "account" && !isLoaded)}
        onClick={() => setOpen(true)}
      >
        <CloudDownloadIcon />
        <T>Open from Ink Cloud…</T>
      </Button>
      {open && (
        <CloudProjects
          key={access === "managed" ? "managed" : userId}
          {...destination}
          canList={access === "managed" || isSignedIn}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function CloudProjects({
  requestHost,
  environmentId,
  machine,
  onOpen,
  onClose,
  canList,
}: Destination & { readonly onClose: () => void; readonly canList: boolean }) {
  const gt = useGT();
  const id = useId();
  const { signIn, startingSignIn } = useInkSignIn();
  const [list, setList] = useState<CloudList | null>(null);
  const [project, setProject] = useState<SyncProject | null>(null);
  const [release, setRelease] = useState("");
  const [result, setResult] = useState<CloudPreview | CloudFolder | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const load = useStableCallback(async (signal: AbortSignal) => {
    try {
      const projects = await syncRequest<CloudList>(
        inkApiTarget(requestHost),
        "/api/ink/cloud/projects",
        undefined,
        signal,
      );
      if (!signal.aborted) setList(projects);
    } catch (cause) {
      if (!signal.aborted)
        setError(cause instanceof Error ? cause.message : gt`Couldn’t load projects.`);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- list this account's private projects only while its picker is open
  useEffect(() => {
    if (!canList) return;
    const controller = new AbortController();
    request.current = controller;
    void load(controller.signal);
    return () => controller.abort();
  }, [canList, load]);

  const back = () => {
    setResult(null);
    setAccepted(false);
    setError(null);
  };
  const reload = () => {
    back();
    setProject(null);
    setList(null);
    if (request.current) void load(request.current.signal);
  };

  const preview = result && "review" in result ? result : null;
  const folder = result && "path" in result ? result : null;
  const opening = busy && result !== null;
  const fromRelease = project?.save === 0;
  const releaseNumber = Number(release);
  const invalid =
    fromRelease &&
    (!Number.isSafeInteger(releaseNumber) || releaseNumber < 1 || releaseNumber > project.release);
  const ready = project && list && !busy && !invalid && (!preview || project.linked || accepted);
  const submit = async () => {
    const signal = request.current?.signal;
    if (!ready || !signal || signal.aborted) return;
    setBusy(true);
    setError(null);
    try {
      // A linked folder can be returned on the first request. Never repeat a link after a failed open.
      const response =
        folder ??
        (await openCloudProject(
          { environmentId, requestHost },
          {
            installationId: list.installationId,
            accountId: list.accountId,
            projectId: project.id,
            expectedSave: project.save,
            ...(fromRelease ? { release: releaseNumber } : {}),
            ...(preview ? { confirm: preview.review } : {}),
          },
          signal,
        ));
      if (signal.aborted) return;
      setResult(response);
      if ("path" in response) {
        await onOpen({ path: response.path, title: response.name });
        if (!signal.aborted) onClose();
      } else {
        setAccepted(false);
      }
    } catch (cause) {
      if (!signal.aborted)
        setError(cause instanceof Error ? cause.message : gt`Couldn’t open that project`);
    }
    if (!signal.aborted) setBusy(false);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !opening) onClose();
      }}
    >
      <DialogPopup data-ink-solid-surface="" className="sm:max-w-md" showCloseButton={!opening}>
        <form
          className="flex min-h-0 flex-col text-sm wrap-anywhere"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle className="me-5">
              <T>Open from Ink Cloud</T>
            </DialogTitle>
            {machine && (
              <DialogDescription className="wrap-anywhere">
                {gt`Open on ${{ machine }}`}
              </DialogDescription>
            )}
          </DialogHeader>
          <DialogPanel>
            {!canList ? (
              <p>
                <T>Sign in to see your Ink Cloud projects.</T>
              </p>
            ) : folder ? (
              <p>{folder.path}</p>
            ) : preview && project ? (
              <>
                <div>
                  <h3 className="font-medium">
                    <bdi>{preview.name}</bdi>
                  </h3>
                  <p className="text-muted-foreground">
                    {fromRelease
                      ? gt`Start private work from release ${{ release: releaseNumber }}. Published releases stay unchanged.`
                      : gt`Open private save ${{ save: project.save }}. Changes sync automatically.`}
                  </p>
                </div>
                {preview.warning && <p role="alert">{preview.warning}</p>}
                {preview.files.length > 0 ? (
                  <SyncFiles label={gt`Files to sync`} files={preview.files} />
                ) : (
                  <p>
                    <T>No files to sync.</T>
                  </p>
                )}
                <SyncFiles label={gt`Only in Ink Cloud`} files={preview.excluded} />
                {!project.linked && (
                  <label className="flex cursor-pointer items-start gap-2.5">
                    <Checkbox
                      checked={accepted}
                      disabled={busy}
                      onCheckedChange={setAccepted}
                      className="mt-0.5"
                    />
                    <T>
                      I understand that hosted agents must check the latest save before replacing
                      files.
                    </T>
                  </label>
                )}
              </>
            ) : list ? (
              list.projects.length === 0 ? (
                <p role="status">
                  <T>No projects in Ink Cloud yet.</T>
                </p>
              ) : (
                <>
                  <RadioGroup
                    className="max-h-60 overflow-y-auto"
                    aria-label={gt`Ink Cloud projects`}
                    disabled={busy}
                    value={project?.id ?? ""}
                    onValueChange={(value) => {
                      const next = list.projects.find((item) => item.id === value);
                      if (!next) return;
                      setProject(next);
                      setRelease(String(next.release));
                      setError(null);
                    }}
                  >
                    {list.projects.map((item) => (
                      <label
                        key={item.id}
                        className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-md px-2 py-2 hover:bg-accent/50 has-data-checked:bg-accent has-data-disabled:cursor-default"
                      >
                        <Radio value={item.id} disabled={!item.save && !item.release} />
                        <bdi className="min-w-0 flex-1 font-medium">{item.name}</bdi>
                        <span className="max-w-1/2 text-end text-xs tabular-nums text-muted-foreground">
                          {item.save
                            ? gt`Save ${{ save: item.save }}`
                            : item.release
                              ? gt`Release ${{ release: item.release }}`
                              : gt`No saves or releases`}
                        </span>
                      </label>
                    ))}
                  </RadioGroup>
                  {fromRelease && (
                    <div className="space-y-1.5">
                      <Label htmlFor={id}>
                        <T>Release number</T>
                      </Label>
                      <Input
                        id={id}
                        type="number"
                        min={1}
                        max={project.release}
                        value={release}
                        disabled={busy}
                        aria-invalid={invalid}
                        aria-describedby={`${id}-range`}
                        onChange={(event) => {
                          setRelease(event.currentTarget.value);
                          setError(null);
                        }}
                      />
                      <p id={`${id}-range`} className="text-xs text-muted-foreground">
                        {gt`Choose a release from 1 to ${{ latest: project.release }} to start private work.`}
                      </p>
                    </div>
                  )}
                </>
              )
            ) : error ? null : (
              <p role="status" className="flex items-center gap-2 text-muted-foreground">
                <Spinner size="sm" />
                <T>Loading projects…</T>
              </p>
            )}
            {error && (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-2 text-destructive-foreground"
              >
                {error}
                {!folder && (
                  <Button size="xs" variant="outline" onClick={reload}>
                    {list ? gt`Refresh projects` : gt`Try again`}
                  </Button>
                )}
              </div>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button variant="ghost" disabled={opening} onClick={preview ? back : onClose}>
              {preview ? gt`Back` : gt`Cancel`}
            </Button>
            {!canList ? (
              <Button disabled={startingSignIn} onClick={signIn}>
                <T>Sign in</T>
              </Button>
            ) : list?.projects.length ? (
              <Button type="submit" size="multiline" disabled={!ready}>
                {busy && <Spinner size="xs" />}
                {folder
                  ? gt`Open project`
                  : !preview
                    ? gt`Continue`
                    : fromRelease
                      ? gt`Start private work`
                      : gt`Link and open`}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
