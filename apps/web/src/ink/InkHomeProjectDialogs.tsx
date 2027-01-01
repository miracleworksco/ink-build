import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, FolderOpenIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Button } from "../components/ui/button";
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
import { Spinner } from "../components/ui/spinner";
import { cn } from "../lib/utils";
import {
  abbreviateHome,
  joinPath,
  projectFolderName,
  type InkStarterExample,
} from "./inkProjectsHome.logic";
import {
  copyExampleToProject,
  createProjectFolder,
  inkHomeFolderConflict,
  useInkHomeDefaults,
  useInkHomeRequestHost,
  type InkFolderRequest,
} from "./useInkProjectsHome";
import { INK_INSET_FOCUS_RING } from "./inkFocus";

/** What the New project dialog starts from: an empty folder or a copy of a starter example. */
export type NewProjectSource =
  | { readonly kind: "blank" }
  | { readonly kind: "example"; readonly example: InkStarterExample };

export function NewProjectDialog({
  source,
  environmentId = null,
  machine,
  canOpen = true,
  onClose,
  onOpen,
}: {
  readonly source: NewProjectSource | null;
  readonly environmentId?: EnvironmentId | null;
  readonly machine?: string | undefined;
  readonly canOpen?: boolean;
  readonly onClose: () => void;
  readonly onOpen: (request: InkFolderRequest) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={source !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup data-ink-solid-surface="" className="sm:max-w-md">
        {source ? (
          <NewProjectForm
            key={source.kind === "example" ? source.example.id : "blank"}
            source={source}
            environmentId={environmentId}
            machine={machine}
            canOpen={canOpen}
            busy={busy}
            onBusyChange={setBusy}
            onClose={onClose}
            onOpen={onOpen}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

/**
 * Creates (or copies) the project, then opens it before closing, so a failed open leaves the
 * dialog up with a way to try again. One request at a time; an answer about a name or location
 * the user has since edited is dropped.
 */
function NewProjectForm({
  source,
  environmentId,
  machine,
  canOpen,
  busy,
  onBusyChange,
  onClose,
  onOpen,
}: {
  readonly source: NewProjectSource;
  readonly environmentId: EnvironmentId | null;
  readonly machine: string | undefined;
  readonly canOpen: boolean;
  readonly busy: boolean;
  readonly onBusyChange: (busy: boolean) => void;
  readonly onClose: () => void;
  readonly onOpen: (request: InkFolderRequest) => Promise<void>;
}) {
  const gt = useGT();
  const id = useId();
  const defaults = useInkHomeDefaults(environmentId);
  const requestHost = useInkHomeRequestHost(environmentId);
  const example = source.kind === "example" ? source.example : null;
  const [name, setName] = useState(example ? example.name : "");
  const [customParentDir, setCustomParentDir] = useState<string | null>(null);
  const [showLocation, setShowLocation] = useState(false);
  const busyRef = useRef(false);
  const formGeneration = useRef(0);
  const [error, setError] = useState<string | null>(null);
  /** The server's exact folder that already holds this name; the user can open it instead. */
  const [taken, setTaken] = useState<InkFolderRequest | null>(null);
  /** A folder already created or copied by this form, reused if the subsequent open fails. */
  const [createdFolder, setCreatedFolder] = useState<InkFolderRequest | null>(null);

  const edited = () => {
    formGeneration.current += 1;
    setError(null);
    setTaken(null);
    setCreatedFolder(null);
  };

  /** Runs one create-or-open at a time; the dialog closes only once the project is open. */
  const runExclusive = (work: (isCurrent: () => boolean) => Promise<InkFolderRequest | null>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    onBusyChange(true);
    setError(null);
    const generation = formGeneration.current;
    const isCurrent = () => generation === formGeneration.current;
    void work(isCurrent)
      .then(async (request) => {
        if (request === null || !isCurrent()) return;
        try {
          await onOpen(request);
          onBusyChange(false);
          onClose();
        } catch (cause) {
          if (isCurrent())
            setError(cause instanceof Error ? cause.message : gt`Couldn’t open that project`);
        }
      })
      .finally(() => {
        busyRef.current = false;
        onBusyChange(false);
      });
  };

  const parentOverride = showLocation ? customParentDir?.trim() || undefined : undefined;
  const effectiveParent = parentOverride ?? defaults?.defaultParentDir;
  const folder = projectFolderName(name);
  const invalidName = name.length > 0 && !folder;
  const preview =
    effectiveParent && folder
      ? abbreviateHome(joinPath(effectiveParent, folder), defaults?.homeDir)
      : null;

  const submit = () => {
    if (busyRef.current || !canOpen || requestHost === undefined) return;
    if (createdFolder) {
      runExclusive(async () => createdFolder);
      return;
    }
    if (!folder) {
      setError(gt`Give the project a name.`);
      return;
    }
    setTaken(null);
    const newFolder = {
      environmentId,
      requestHost,
      name,
      ...(parentOverride !== undefined ? { parentDir: parentOverride } : {}),
    };
    runExclusive((isCurrent) => {
      const created: Promise<InkFolderRequest> = example
        ? copyExampleToProject({ exampleId: example.id, ...newFolder })
        : createProjectFolder(newFolder).then((answer) => ({
            path: answer.path,
            title: answer.name,
            model: null,
          }));
      return created.then(
        (request) => {
          if (!isCurrent()) return null;
          setCreatedFolder(request);
          return request;
        },
        (cause: unknown) => {
          if (!isCurrent()) return null;
          const conflict = example ? null : inkHomeFolderConflict(cause);
          if (conflict) {
            setTaken({ path: conflict.path, title: name.trim() || conflict.name, model: null });
            setError(gt`A folder named ${{ folder: conflict.name }} is already there.`);
            return null;
          }
          setError(cause instanceof Error ? cause.message : gt`Couldn’t create the project.`);
          return null;
        },
      );
    });
  };

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{example ? <T>Copy to a new project</T> : <T>New project</T>}</DialogTitle>
        {example || machine ? (
          <DialogDescription className="wrap-anywhere">
            {[example?.name, machine].filter(Boolean).join(" · ")}
          </DialogDescription>
        ) : null}
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-3.5">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-name`}>
              <T>Name</T>
            </Label>
            <Input
              id={`${id}-name`}
              autoFocus
              aria-invalid={invalidName}
              aria-describedby={invalidName ? `${id}-name-error` : undefined}
              focusRing="single"
              value={name}
              placeholder={gt`FRC 2026 Robot`}
              onChange={(event) => {
                setName(event.currentTarget.value);
                edited();
              }}
              onFocus={(event) => event.currentTarget.select()}
            />
            {invalidName && (
              <p
                id={`${id}-name-error`}
                role="alert"
                className="text-xs text-destructive-foreground"
              >
                {gt`Include at least one letter (A–Z) or number.`}
              </p>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              aria-expanded={showLocation}
              className={cn(
                INK_INSET_FOCUS_RING,
                "-mx-1 inline-flex w-fit cursor-pointer items-center gap-1 rounded-sm px-1 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:text-foreground",
              )}
              onClick={() => {
                if (!showLocation && customParentDir === null) {
                  setCustomParentDir(defaults?.defaultParentDir ?? "");
                }
                setShowLocation((open) => !open);
                edited();
              }}
            >
              <ChevronRightIcon
                className={cn("-ml-1 size-3.5 transition-transform", showLocation && "rotate-90")}
              />
              <T>Custom location</T>
            </button>
            {showLocation ? (
              <Input
                aria-label={gt`Parent folder`}
                focusRing="single"
                value={customParentDir ?? ""}
                placeholder={defaults?.defaultParentDir ?? "~/.ink-build/projects"}
                onChange={(event) => {
                  setCustomParentDir(event.currentTarget.value);
                  edited();
                }}
              />
            ) : null}
            {preview && <p className="text-xs wrap-anywhere text-muted-foreground">{preview}</p>}
          </div>
        </div>
        {!canOpen ? (
          <p role="status" className="text-sm text-muted-foreground">
            <T>Check the connection and project access on this machine.</T>
          </p>
        ) : null}
        {error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm wrap-anywhere"
          >
            <span className={taken ? "text-muted-foreground" : "text-destructive-foreground"}>
              {error}
            </span>
            {taken ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy || !canOpen}
                onClick={() => runExclusive(async () => taken)}
              >
                <FolderOpenIcon />
                <T>Open it</T>
              </Button>
            ) : null}
          </div>
        ) : null}
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" disabled={busy || !canOpen || !folder || requestHost === undefined}>
          {busy ? <Spinner size="xs" /> : null}
          {createdFolder && !busy ? (
            gt`Open project`
          ) : example ? (
            <T>Copy and open</T>
          ) : (
            <T>Create project</T>
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}
