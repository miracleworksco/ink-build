import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { CheckIcon, EllipsisIcon, FolderIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogPopup,
  DialogTitle,
  DialogHeader,
  DialogPanel,
  DialogDescription,
  DialogFooter,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import {
  Menu,
  MenuItem,
  MenuTrigger,
  MenuPopup,
  MenuSub,
  MenuSubTrigger,
  MenuSubPopup,
  MenuSeparator,
} from "../components/ui/menu";
import { toastManager } from "../components/ui/toast";
import { cn, randomUUID } from "../lib/utils";
import { inkApiTarget, inkFetch } from "./inkApi";
import { INK_INSET_FOCUS_RING } from "./inkFocus";
import { normalizePath } from "./inkProjectsHome.logic";

type Folder = { id: string; name: string };
type Snapshot = { folders: Folder[]; assignments: Record<string, string> };
type Edit = { kind: "create"; root?: string } | { kind: "rename" | "delete"; folder: Folder };
const endpoint = "/api/ink/project-folders";
const dragType = "application/x-ink-project";

export function useProjectFolders(host: EnvironmentId | null | undefined) {
  const gt = useGT();
  const [data, setData] = useState<Snapshot | null>(null);
  const [selected, select] = useState<string | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [saving, setSaving] = useState(false);
  const pending = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh Home metadata when this client comes back into focus.
  useEffect(() => {
    if (host === undefined || saving) return;
    const refresh = async () => {
      pending.current?.abort();
      const controller = new AbortController();
      pending.current = controller;
      try {
        const response = await inkFetch(inkApiTarget(host), endpoint, {
          signal: controller.signal,
        });
        if (!response.ok) return;
        const result: Snapshot = await response.json();
        if (!controller.signal.aborted && Array.isArray(result.folders) && result.assignments)
          setData(result);
      } catch {
        /* Home stays usable offline and retries on focus. */
      }
    };
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      pending.current?.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [host, saving]);
  const folders = data?.folders ?? [];
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const active = selected && byId.has(selected) ? selected : null;
  const folderFor = (root: string) => byId.get(data?.assignments[normalizePath(root)] ?? "");
  const save = async (next: Snapshot) => {
    if (!data || saving || host === undefined) return;
    pending.current?.abort();
    setSaving(true);
    const failed = () => {
      toastManager.add({ type: "error", title: gt`Couldn’t save folders. Please try again.` });
    };
    try {
      const response = await inkFetch(inkApiTarget(host), endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...next, previous: data }),
      });
      if (response.status === 409) {
        toastManager.add({
          type: "error",
          title: gt`Folders changed on another device. Please try again.`,
        });
        setEdit(null);
      } else if (response.ok) {
        setData(await response.json());
        setEdit(null);
      } else {
        failed();
      }
    } catch {
      failed();
    }
    setSaving(false);
  };
  const move = (root: string, id: string | null) => {
    const assignments = { ...data?.assignments };
    if (id) assignments[normalizePath(root)] = id;
    else delete assignments[normalizePath(root)];
    void save({ folders, assignments });
  };
  const submit = (edit: Edit, name: string) => {
    const assignments = { ...data?.assignments };
    if (edit.kind === "create") {
      const id = randomUUID();
      if (edit.root) assignments[normalizePath(edit.root)] = id;
      void save({ folders: [...folders, { id, name }], assignments });
    } else if (edit.kind === "rename") {
      void save({
        folders: folders.map((f) => (f.id === edit.folder.id ? { ...f, name } : f)),
        assignments,
      });
    } else {
      void save({
        folders: folders.filter((f) => f.id !== edit.folder.id),
        assignments: Object.fromEntries(
          Object.entries(assignments).filter(([, id]) => id !== edit.folder.id),
        ),
      });
    }
  };
  return { ready: !!data, folders, active, select, folderFor, move, edit, setEdit, submit, saving };
}

type Controls = ReturnType<typeof useProjectFolders>;
export function ProjectFolderBar({
  controls,
  projects,
  totalCount,
}: {
  controls: Controls;
  projects: readonly { root: string }[];
  totalCount: number;
}) {
  const gt = useGT();
  const [over, setOver] = useState<string | null>(null);
  const { folders, active, select, move, edit, setEdit, folderFor } = controls;
  if (!controls.ready) return null;
  const dialog = edit && <FolderDialog controls={controls} edit={edit} />;
  // No folders yet, so no bar: a first-time Home is just the gallery. Each card's menu still
  // offers Move to folder › New folder….
  if (folders.length === 0) return dialog;
  const counts = new Map<string, number>();
  for (const project of projects) {
    const folder = folderFor(project.root);
    if (folder) counts.set(folder.id, (counts.get(folder.id) ?? 0) + 1);
  }
  return (
    <div className="mb-5 flex flex-wrap items-center gap-1.5">
      {[null, ...folders].map((folder) => {
        const id = folder?.id ?? null;
        const key = id ?? "";
        const count = folder ? (counts.get(folder.id) ?? 0) : totalCount;
        return (
          <div
            key={key}
            className={cn(
              "flex max-w-full items-center rounded-full text-xs font-medium transition-colors",
              active === id
                ? "bg-foreground text-background"
                : "bg-muted/45 text-muted-foreground hover:bg-muted hover:text-foreground",
              over === key && "ring-2 ring-primary/60 ring-offset-2 ring-offset-background",
            )}
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes(dragType)) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setOver(key);
              }
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null);
            }}
            onDrop={(event) => {
              event.preventDefault();
              setOver(null);
              const root = event.dataTransfer.getData(dragType);
              if (projects.some((p) => p.root === root)) move(root, id);
            }}
          >
            <button
              type="button"
              aria-pressed={active === id}
              className={cn(
                INK_INSET_FOCUS_RING,
                "flex min-h-8 min-w-0 items-center gap-1.5 rounded-full py-1 pl-3 text-start pointer-coarse:min-h-11",
                folder ? "pr-2" : "pr-3",
              )}
              onClick={() => select(id)}
            >
              <span className="min-w-0 wrap-anywhere">{folder?.name ?? gt`All`}</span>
              <span className="shrink-0 text-2xs font-normal tabular-nums">({count})</span>
            </button>
            {folder && (
              <Menu>
                <MenuTrigger
                  aria-label={gt`Folder actions for ${{ folder: folder.name }}`}
                  render={
                    <button
                      type="button"
                      className={cn(
                        INK_INSET_FOCUS_RING,
                        "grid size-8 shrink-0 place-items-center rounded-full pointer-coarse:size-11",
                      )}
                    />
                  }
                >
                  <EllipsisIcon className="size-4" />
                </MenuTrigger>
                <MenuPopup>
                  <MenuItem onClick={() => setEdit({ kind: "rename", folder })}>
                    <T>Rename folder</T>
                  </MenuItem>
                  <MenuItem
                    variant="destructive"
                    onClick={() => setEdit({ kind: "delete", folder })}
                  >
                    <T>Delete folder</T>
                  </MenuItem>
                </MenuPopup>
              </Menu>
            )}
          </div>
        );
      })}
      <Button
        variant="ghost-muted"
        size="xs"
        className="pointer-coarse:h-11"
        onClick={() => setEdit({ kind: "create" })}
      >
        <PlusIcon />
        <T>New folder</T>
      </Button>
      {dialog}
    </div>
  );
}

function FolderDialog({ controls, edit }: { controls: Controls; edit: Edit }) {
  const gt = useGT();
  const [value, setValue] = useState(edit.kind === "create" ? "" : edit.folder.name);
  const name = value.trim();
  const deleting = edit.kind === "delete";
  const duplicate =
    !deleting &&
    controls.folders.some(
      (f) =>
        f.name.toLowerCase() === name.toLowerCase() &&
        (edit.kind === "create" || f.id !== edit.folder.id),
    );
  const close = () => controls.setEdit(null);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup
        data-ink-solid-surface=""
        bottomStickOnMobile={false}
        className="overflow-hidden sm:max-w-sm"
      >
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (name && !duplicate) controls.submit(edit, name);
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {deleting
                ? gt`Delete folder?`
                : edit.kind === "create"
                  ? gt`New folder`
                  : gt`Rename folder`}
            </DialogTitle>
            {edit.kind === "rename" && (
              <DialogDescription className="wrap-anywhere">{edit.folder.name}</DialogDescription>
            )}
            {deleting && (
              <DialogDescription className="wrap-anywhere">{gt`Only “${{ folder: edit.folder.name }}” will be removed. Your projects stay in All and on disk.`}</DialogDescription>
            )}
          </DialogHeader>
          {!deleting && (
            <DialogPanel>
              <Input
                autoFocus
                aria-label={gt`Folder name`}
                placeholder={gt`Folder name`}
                maxLength={80}
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
              {duplicate && (
                <p className="mt-2 text-xs text-destructive-foreground">
                  <T>This folder name is already in use.</T>
                </p>
              )}
            </DialogPanel>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              variant={deleting ? "destructive-outline" : "default"}
              disabled={!name || duplicate || controls.saving}
            >
              {deleting ? gt`Delete folder` : edit.kind === "create" ? gt`Create folder` : gt`Save`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function projectFolderProps(controls: Controls, root: string) {
  const current = controls.folderFor(root);
  return {
    draggable: controls.ready && !controls.saving,
    onDragStart: (event: React.DragEvent) => {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(dragType, root);
    },
    folderTag:
      !controls.active && current ? (
        <span className="inline-flex max-w-[45%] shrink-0 items-center gap-1 rounded-full bg-muted/60 px-1.5 py-0.5 text-2xs text-muted-foreground">
          <FolderIcon className="size-3 shrink-0" />
          <span className="truncate">{current.name}</span>
        </span>
      ) : null,
    folderMenu: controls.ready ? (
      <MenuSub>
        <MenuSubTrigger disabled={controls.saving}>
          <FolderIcon />
          <T>Move to folder</T>
        </MenuSubTrigger>
        <MenuSubPopup className="max-w-[min(16rem,80vw)]">
          {controls.folders.map((f) => (
            <MenuItem key={f.id} onClick={() => controls.move(root, f.id)}>
              <span className="truncate">{f.name}</span>
              {current?.id === f.id && <CheckIcon className="ml-auto" />}
            </MenuItem>
          ))}
          {current && (
            <MenuItem onClick={() => controls.move(root, null)}>
              <T>Remove from folder</T>
            </MenuItem>
          )}
          {controls.folders.length > 0 && <MenuSeparator />}
          <MenuItem onClick={() => controls.setEdit({ kind: "create", root })}>
            <PlusIcon />
            <T>New folder…</T>
          </MenuItem>
        </MenuSubPopup>
      </MenuSub>
    ) : null,
  };
}
