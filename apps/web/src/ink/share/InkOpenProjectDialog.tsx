import { parsePastedInkProject, type InkProjectLink } from "@t3tools/shared/inkProjectLinks";
import { T, useGT } from "gt-react";
import { useId, useState } from "react";

import { useInkAccount } from "../../cloud/inkAccount";
import { hasInkAccountConfig } from "../../cloud/publicConfig";
import { useInkSignIn } from "../../components/account/useInkSignIn";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import { isRecord } from "../inkUtil";
import {
  downloadPublishedProject,
  useInkHomeRequestHost,
  useInkProjectOpener,
  type InkFolderRequest,
} from "../useInkProjectsHome";
import { askToOpenInkProject, useInkOpenProjectStore } from "./inkOpenProject";

/** Asks before a published project is downloaded, whether a link or a pasted address named it. */
export function InkOpenProjectDialogHost() {
  const open = useInkOpenProjectStore((store) => store.request !== null);
  return open ? <ConnectedProjectDialog /> : null;
}

function ConnectedProjectDialog() {
  const { openFolder, canOpenFolder } = useInkProjectOpener();
  return <InkOpenProjectDialog openFolder={openFolder} canOpenFolder={canOpenFolder} />;
}

interface FolderOpener {
  readonly openFolder: (folder: InkFolderRequest) => Promise<void>;
  readonly canOpenFolder: boolean;
}

export function InkOpenProjectDialog(opener: FolderOpener) {
  const request = useInkOpenProjectStore((store) => store.request);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open && !busy) askToOpenInkProject(null);
      }}
    >
      <DialogPopup data-ink-solid-surface="" className="sm:max-w-md">
        {request ? (
          <OpenProjectForm
            key={request === "paste" ? request : JSON.stringify(request)}
            link={request === "paste" ? null : request}
            busy={busy}
            onBusyChange={setBusy}
            {...opener}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function OpenProjectForm({
  link,
  busy,
  onBusyChange,
  openFolder,
  canOpenFolder,
}: FolderOpener & {
  readonly link: InkProjectLink | null;
  readonly busy: boolean;
  readonly onBusyChange: (busy: boolean) => void;
}) {
  const gt = useGT();
  const id = useId();
  const requestHost = useInkHomeRequestHost(null);
  const { isSignedIn } = useInkAccount();
  const { signIn, startingSignIn } = useInkSignIn();
  const [address, setAddress] = useState("");
  const [error, setError] = useState<{ readonly code: string; readonly text: string } | null>(null);
  /** Already downloaded: a failed open is retried without a second copy. */
  const [downloaded, setDownloaded] = useState<Awaited<
    ReturnType<typeof downloadPublishedProject>
  > | null>(null);
  const project = link ? { ...link, origin: null } : parsePastedInkProject(address);
  const unreadable = address.trim() !== "" && project === null;

  const submit = async () => {
    if (busy || !project || requestHost === undefined) return;
    onBusyChange(true);
    setError(null);
    try {
      const folder = downloaded ?? (await downloadPublishedProject({ ...project, requestHost }));
      setDownloaded(folder);
      const { path, title, model } = folder;
      await openFolder({ path, title, ...(model === undefined ? {} : { model }) });
      askToOpenInkProject(null);
      if (!folder.underGit)
        toastManager.add({
          type: "warning",
          title: gt`This project isn’t under Git yet`,
          description: gt`Git is missing or failed here. The design works without it, and publishing it will offer to set Git up.`,
        });
    } catch (cause) {
      const answer = cause instanceof Error && "answer" in cause ? cause.answer : null;
      const body = isRecord(answer) && isRecord(answer.body) ? answer.body : null;
      const code = typeof body?.code === "string" ? body.code : "";
      setError({
        code,
        text:
          code === "not-found"
            ? gt`That project isn’t online, or it’s private. If it’s yours, sign in and try again.`
            : code === "other-server"
              ? gt`That address isn’t on the Ink Cloud this app uses.`
              : cause instanceof Error
                ? cause.message
                : gt`Couldn’t open that project`,
      });
    }
    onBusyChange(false);
  };

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <DialogHeader>
        <DialogTitle className="wrap-anywhere">
          {link
            ? gt`Open ${{ project: `${link.owner}/${link.project}` }}?`
            : gt`Open a published project`}
        </DialogTitle>
        {link?.release ? (
          <DialogDescription>{gt`Release ${{ release: link.release }}`}</DialogDescription>
        ) : null}
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-3.5 text-sm">
          {link ? null : (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-address`}>
                <T>Project page address</T>
              </Label>
              <Input
                id={`${id}-address`}
                autoFocus
                focusRing="single"
                value={address}
                disabled={busy}
                placeholder="inkbuild.com/owner/project"
                aria-invalid={unreadable}
                aria-describedby={`${id}-reads`}
                onChange={(event) => {
                  setAddress(event.currentTarget.value);
                  setError(null);
                  setDownloaded(null);
                }}
              />
              <p id={`${id}-reads`} className="min-h-4 text-xs wrap-anywhere text-muted-foreground">
                {project
                  ? project.release
                    ? gt`${{ project: `${project.owner}/${project.project}` }}, release ${{ release: project.release }}`
                    : gt`${{ project: `${project.owner}/${project.project}` }}, the latest release`
                  : unreadable
                    ? gt`Paste the address of a project’s page.`
                    : null}
              </p>
            </div>
          )}
        </div>
        {error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 text-sm wrap-anywhere text-destructive-foreground"
          >
            {error.text}
            {!isSignedIn &&
            hasInkAccountConfig() &&
            ["not-found", "unauthorized"].includes(error.code) ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={startingSignIn}
                onClick={signIn}
              >{gt`Sign in`}</Button>
            ) : null}
          </div>
        ) : null}
      </DialogPanel>
      <DialogFooter>
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={() => askToOpenInkProject(null)}
        >
          <T>Cancel</T>
        </Button>
        <Button
          type="submit"
          disabled={busy || !project || requestHost === undefined || !canOpenFolder}
        >
          {busy ? <Spinner size="xs" /> : null}
          {downloaded && !busy ? gt`Open project` : gt`Download and open`}
        </Button>
      </DialogFooter>
    </form>
  );
}
