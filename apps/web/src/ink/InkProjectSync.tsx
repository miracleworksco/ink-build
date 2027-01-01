import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { isInkProjectName } from "@t3tools/shared/inkProjectLinks";
import { useGT } from "gt-react";
import { CloudAlertIcon, CloudCheckIcon, CloudOffIcon, CloudUploadIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { useInkAccount } from "../cloud/inkAccount";
import { hasInkAccountConfig } from "../cloud/publicConfig";
import { useInkSignIn } from "../components/account/useInkSignIn";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Spinner } from "../components/ui/spinner";
import { useStableCallback } from "../hooks/useStableCallback";
import { projectFolderName } from "./inkProjectsHome.logic";
import { LinkedProject, SyncFiles } from "./InkSyncDetails";
import type { SyncProject, SyncStatus } from "./projectSyncApi";
import { useInkProjectSync, type ProjectSync } from "./useInkProjectSync";

type Project = Pick<EnvironmentProject, "id" | "environmentId" | "workspaceRoot" | "title">;

/** Changing bots keeps one session. Changing the folder, host or account drops every private view. */
export function InkProjectSync({ project }: { project: Project }) {
  const { isLoaded, isSignedIn, userId } = useInkAccount();
  return isLoaded ? (
    <SyncControl
      key={JSON.stringify([project.environmentId, project.id, project.workspaceRoot, userId])}
      project={project}
      signedIn={isSignedIn}
    />
  ) : null;
}

function syncIndicator(sync: ProjectSync, gt: ReturnType<typeof useGT>) {
  const { status, operation, offline, canConnect } = sync;
  if (status && !status.linked) return [CloudUploadIcon, null] as const;
  if (status && !canConnect) return [CloudOffIcon, gt`Sign in`] as const;
  if (operation === "save" || operation === "restore" || operation === "resolve")
    return [CloudUploadIcon, gt`Saving`] as const;
  if (offline || status?.state === "offline") return [CloudOffIcon, gt`Offline`] as const;
  if (!status) return [CloudUploadIcon, gt`Checking…`] as const;
  if (status.state === "pending") return [CloudUploadIcon, gt`Saving`] as const;
  if (status.state === "saved" && !sync.error) return [CloudCheckIcon, gt`Saved`] as const;
  return [CloudAlertIcon, gt`Needs review`] as const;
}

function SyncControl({ project, signedIn }: { project: Project; signedIn: boolean }) {
  const gt = useGT();
  const [dialog, setDialog] = useState<"link" | "status" | null>(null);
  const sync = useInkProjectSync(
    { environmentId: project.environmentId, projectId: project.id },
    signedIn,
  );
  const { status, offline, canConnect } = sync;
  const local = status && !status.linked;
  if (local && (status.configured === false || (!status.managed && !hasInkAccountConfig())))
    return null;
  const label = local ? gt`Save to Ink Cloud` : gt`Ink Cloud`;
  const [Icon, indicator] = syncIndicator(sync, gt);
  const close = () => {
    sync.dismiss();
    setDialog(null);
  };

  return (
    <Dialog
      open={dialog !== null}
      onOpenChange={(next) => {
        if (next) setDialog(local ? "link" : "status");
        else if (!sync.writing) close();
      }}
    >
      <div className="shrink-0 px-2 pt-1">
        <DialogTrigger
          render={
            <Button size="xs-multiline" variant="ghost-muted" className="w-full justify-start" />
          }
        >
          <Icon aria-hidden className="size-4" />
          <span className="min-w-0 text-start wrap-anywhere">{label}</span>
          {indicator && (
            <span aria-live="polite" className="ms-auto min-w-0 text-end wrap-anywhere">
              {indicator}
            </span>
          )}
        </DialogTrigger>
      </div>
      <DialogPopup
        data-ink-solid-surface=""
        showCloseButton={!sync.writing}
        className="wrap-anywhere"
      >
        {dialog && (
          <>
            <DialogHeader>
              <DialogTitle className="me-6">{label}</DialogTitle>
              <DialogDescription>
                {local
                  ? gt`Design files sync automatically. Saves stay private and published releases don’t change.`
                  : [status?.name ?? project.title, indicator].join(" · ")}
              </DialogDescription>
            </DialogHeader>
            {offline || sync.error ? (
              <div
                role="alert"
                className="max-h-28 overflow-auto px-6 pb-3 text-sm text-destructive-foreground"
              >
                {sync.error ?? offline}
              </div>
            ) : null}
            {!status ? (
              <DialogPanel>
                {sync.busy ? (
                  <Spinner size="sm" />
                ) : (
                  <Button variant="outline" onClick={() => void sync.run()}>{gt`Try again`}</Button>
                )}
              </DialogPanel>
            ) : status.linked ? (
              <LinkedProject
                key={JSON.stringify([status.installationId, status.accountId, status.projectId])}
                sync={sync}
                status={status}
                host={project.environmentId}
                close={close}
                signIn={!canConnect && <SignIn />}
              />
            ) : !canConnect ? (
              <DialogPanel>
                <SignIn />
              </DialogPanel>
            ) : dialog === "link" ? (
              <LinkFolder title={project.title} sync={sync} close={close} />
            ) : (
              <DialogPanel>
                <p role="status">{status.message ?? gt`This folder is local.`}</p>
                <Button onClick={() => setDialog("link")}>{gt`Save to Ink Cloud`}</Button>
              </DialogPanel>
            )}
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function SignIn() {
  const gt = useGT();
  const { signIn, startingSignIn } = useInkSignIn();
  return hasInkAccountConfig() ? (
    <Button
      size="multiline"
      disabled={startingSignIn}
      onClick={signIn}
    >{gt`Sign in to Ink Account`}</Button>
  ) : (
    <p>{gt`Ink Account sign-in isn’t configured in this build.`}</p>
  );
}

function LinkFolder({
  title,
  sync,
  close,
}: {
  title: string;
  sync: ProjectSync;
  close: () => void;
}) {
  const gt = useGT();
  const id = useId();
  const [name, setName] = useState(() =>
    isInkProjectName("me", title) ? title : (projectFolderName(title) ?? ""),
  );
  const [draft, setDraft] = useState<{
    projects: SyncProject[];
    selected: SyncProject | null;
    preview: SyncStatus;
  } | null>(null);
  const { busy, writing, run } = sync;
  const selected = draft?.selected;
  const preview = draft?.preview;
  const projects = draft?.projects ?? [];
  const identity = { installationId: preview?.installationId, accountId: preview?.accountId };
  const inspect = useStableCallback(async (project: SyncProject | null) => {
    const next = await run(
      project ? { action: "preview", projectId: project.id, ...identity } : { action: "preview" },
    );
    if (!next) return;
    const choices = next.projects ?? projects;
    setDraft({
      projects: choices,
      selected: choices.find((item) => item.id === project?.id) ?? project,
      preview: next,
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- inspect only after the owner opens Save to Ink Cloud
  useEffect(() => {
    void inspect(null);
  }, [inspect]);

  const invalid = !isInkProjectName("me", name.trim());
  const taken = projects.some((project) => project.name === name.trim());
  const needsSelection = preview?.managed && !selected;
  const empty = !preview?.files?.length;
  const replacing = new Set(
    preview?.cloudChanges?.filter((path) => preview.localChanges?.includes(path)),
  );
  const ready =
    preview?.review &&
    identity.installationId &&
    identity.accountId &&
    !busy &&
    !sync.error &&
    !needsSelection &&
    (selected || (!invalid && !taken && !empty));
  const save = async () => {
    if (!ready) return;
    const reviewed = { ...identity, review: preview.review };
    const next = await run(
      selected
        ? {
            action: "link",
            projectId: selected.id,
            expectedSave: preview.cloudSave ?? selected.save,
            ...reviewed,
          }
        : { action: "create", name: name.trim(), ...reviewed },
    );
    if (next?.linked && next.state === "saved") close();
  };
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <DialogPanel>
        {sync.operation === "preview" ? (
          <p role="status" className="flex items-center gap-2 text-muted-foreground">
            <Spinner size="sm" />
            {gt`Checking files…`}
          </p>
        ) : preview ? (
          <>
            {projects.length > 0 && (
              <div className="space-y-1.5">
                <Label htmlFor={id}>{gt`Destination`}</Label>
                <Select
                  value={selected?.id ?? (needsSelection ? null : "new")}
                  disabled={busy}
                  onValueChange={(value) => {
                    if (value)
                      void inspect(projects.find((project) => project.id === value) ?? null);
                  }}
                >
                  <SelectTrigger id={id}>
                    <SelectValue className="whitespace-normal wrap-anywhere">
                      {selected?.name ?? (needsSelection ? gt`Choose a project` : gt`New project`)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup alignItemWithTrigger={false} className="max-w-(--anchor-width)">
                    {!preview.managed && <SelectItem value="new">{gt`New project`}</SelectItem>}
                    {projects.map((project) => (
                      <SelectItem key={project.id} value={project.id} disabled={!project.save}>
                        <span className="wrap-anywhere">{project.name}</span>
                        {!project.save && (
                          <span className="ms-2 text-muted-foreground">{gt`Release only`}</span>
                        )}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                {projects.some((project) => !project.save) && (
                  <p className="text-xs text-muted-foreground">
                    {gt`To start from a release, use Open from Ink Cloud in Projects.`}
                  </p>
                )}
              </div>
            )}
            {selected ? (
              <p>
                {gt`Local files replace matching design files in save ${{ save: preview.cloudSave ?? selected.save }}. Other cloud files stay in place.`}
              </p>
            ) : (
              !preview.managed && (
                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-name`}>{gt`Project name`}</Label>
                  <Input
                    id={`${id}-name`}
                    focusRing="single"
                    value={name}
                    onChange={(event) => setName(event.currentTarget.value)}
                    maxLength={64}
                    disabled={busy}
                    aria-invalid={invalid || taken}
                    aria-describedby={invalid || taken ? `${id}-hint` : undefined}
                  />
                  {(invalid || taken) && (
                    <p id={`${id}-hint`} className="text-xs text-muted-foreground">
                      {taken
                        ? gt`That name is taken. Choose another name or select the existing project above.`
                        : gt`Start with a letter or digit. Use letters, digits, dots, dashes and underscores.`}
                    </p>
                  )}
                </div>
              )
            )}
            {sync.status?.message && <p role="status">{sync.status.message}</p>}
            {empty && !selected && (
              <p>{gt`Add a design file to this folder before creating a project.`}</p>
            )}
            <SyncFiles
              label={gt`Files to sync`}
              files={preview.files?.filter((path) => !replacing.has(path))}
            />
            <SyncFiles label={gt`Replaced in Ink Cloud`} files={[...replacing]} />
            <SyncFiles
              label={gt`Added to this folder`}
              files={preview.cloudChanges?.filter((path) => !replacing.has(path))}
            />
            <SyncFiles label={gt`Excluded from sync`} files={preview.excluded} />
            <SyncFiles label={gt`Only in Ink Cloud`} files={preview.cloudOnly} />
            <p className="text-xs text-muted-foreground">
              {gt`Hosted agents will need to check the latest save before replacing files.`}
            </p>
          </>
        ) : null}
        {!busy && (sync.error || !preview?.review || empty) && (
          <Button
            variant="outline"
            size="sm-multiline"
            onClick={() => void inspect(selected ?? null)}
          >
            {gt`Check files again`}
          </Button>
        )}
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost" disabled={writing} onClick={close}>{gt`Cancel`}</Button>
        <Button type="submit" size="multiline" disabled={!ready}>
          {writing && <Spinner size="xs" />}
          {selected || preview?.managed ? gt`Link project` : gt`Create project`}
        </Button>
      </DialogFooter>
    </form>
  );
}
