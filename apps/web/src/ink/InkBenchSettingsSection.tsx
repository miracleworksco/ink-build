import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { CheckIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { useOptionalSettingsScope } from "../components/settings/SettingsScopeContext";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Skeleton } from "../components/ui/skeleton";
import { Spinner } from "../components/ui/spinner";
import { Textarea } from "../components/ui/textarea";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { Toggle as ChipToggle } from "../components/ui/toggle";
import { InkErrorDetail } from "./InkErrorDetail";
import { formatInkError, inkApiTarget, inkJsonRequest } from "./inkApi";
import { useInkProcurementStore } from "./useInkProcurement";

type Altitude = "adaptive" | "guided" | "direct";
type SourcingRegion = "any" | "us" | "eu" | "asia";

/** Unselected segment labels read brighter than the default, and still brighten under the pointer. */
const SEGMENT_REST_TEXT = "text-foreground/75 in-[[data-slot=toggle]:hover]:text-foreground";

const isSourcingRegion = (value: unknown): value is SourcingRegion =>
  value === "any" || value === "us" || value === "eu" || value === "asia";

interface ShopProfile {
  readonly id: string;
  readonly name: string;
  readonly altitude: Altitude;
  readonly capabilities: readonly string[];
  readonly body: string;
  /** Absent from hosts that predate the setting; the control then stays hidden. */
  readonly sourcingRegion?: SourcingRegion;
}

interface ShopProfilePayload {
  readonly version?: string;
  readonly activeId: string;
  readonly activePath: string;
  /** `none` until a profile is saved: the form then shows the in-memory default. */
  readonly source: string;
  readonly projectOverridePath: string | null;
  readonly profile: ShopProfile;
  readonly profiles: readonly Pick<ShopProfile, "id" | "name">[];
  readonly presets: readonly {
    readonly id: string;
    readonly name: string;
    readonly tagline: string;
  }[];
}

type ProfileAnswer = ShopProfilePayload & {
  readonly error?: string;
  readonly current?: ShopProfilePayload;
};

type SettingEdit = {
  readonly altitude?: Altitude;
  readonly capabilities?: readonly string[];
  readonly sourcingRegion?: SourcingRegion;
};

/** A write, or one worked out from the profile the host confirmed once earlier writes settle. */
type QueuedAction = Record<string, unknown> | ((saved: ShopProfile) => Record<string, unknown>);

/** Re-reads the shop behind the Parts panel, so closing Settings shows the change at once. */
function refreshParts() {
  void useInkProcurementStore.getState().refreshShop();
}

/**
 * Settings editor for the active Shop Profile: a plain Markdown file in `~/.ink/profiles/`
 * (or a project's `.ink/shop.md`) that agents read once at session start and the Parts panel
 * uses to decide what can be made in-house. Name and memory commit on blur; tone and
 * capabilities save as they are toggled.
 */
export function InkBenchSettingsSection({
  projectId = null,
}: {
  readonly projectId?: string | null;
}) {
  const environmentId = useOptionalSettingsScope()?.target?.environmentId ?? null;
  const endpoint = projectId
    ? `/api/ink/shop-profile?projectId=${encodeURIComponent(projectId)}`
    : "/api/ink/shop-profile";
  // Settings keeps this page mounted across machine and project picks. A fresh editor per scope
  // keeps one scope's late save answer and unsaved draft out of the next scope's profile.
  return (
    <ShopProfileEditor
      key={`${environmentId ?? ""}\0${endpoint}`}
      environmentId={environmentId}
      endpoint={endpoint}
    />
  );
}

function ShopProfileEditor({
  environmentId,
  endpoint,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly endpoint: string;
}) {
  const gt = useGT();
  const target = inkApiTarget(environmentId);

  const altitudeOptions: ReadonlyArray<{
    readonly value: Altitude;
    readonly label: string;
    readonly description: string;
  }> = [
    {
      value: "adaptive",
      label: gt`Adaptive`,
      description: gt`Matches your level of detail`,
    },
    {
      value: "guided",
      label: gt`Guided`,
      description: gt`Visual options with suggested defaults`,
    },
    {
      value: "direct",
      label: gt`Direct`,
      description: gt`Calculations and exact part choices`,
    },
  ];
  const regionOptions: ReadonlyArray<{ readonly value: SourcingRegion; readonly label: string }> = [
    { value: "any", label: gt`Any` },
    { value: "us", label: gt`US` },
    { value: "eu", label: gt`Europe` },
    { value: "asia", label: gt`Asia / China` },
  ];
  const capabilityOptions: ReadonlyArray<{ readonly tag: string; readonly label: string }> = [
    { tag: "3d-printer", label: gt`3D printer` },
    { tag: "laser", label: gt`Laser` },
    { tag: "cnc-router", label: gt`CNC router` },
    { tag: "cnc-mill", label: gt`CNC mill` },
    { tag: "sheet-metal", label: gt`Sheet metal` },
    { tag: "lathe", label: gt`Lathe` },
    { tag: "welder", label: gt`Welder` },
    { tag: "pcb-assembly", label: gt`PCB assembly` },
    { tag: "hand-tools", label: gt`Hand tools` },
  ];

  const [data, setData] = useState<ShopProfilePayload | null>(null);
  const [loadedAttempt, setLoadedAttempt] = useState<number | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const loading = loadedAttempt !== loadAttempt;
  /** What went wrong, worded on screen by kind; `detail` is the host's own text, shown on hover. */
  const [error, setError] = useState<{
    readonly kind: "load" | "request" | "name";
    readonly detail: string | null;
  } | null>(null);
  const [pending, setPending] = useState(0);
  const [switching, setSwitching] = useState(false);
  const [conflict, setConflict] = useState<{ replacement: ShopProfilePayload | null } | null>(null);
  const locked = switching || conflict !== null;
  const busy = locked || pending > 0;
  /** Writes go out one at a time, in the order they were made. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const confirmed = useRef<ShopProfilePayload | null>(null);
  const inflightSave = useRef<{
    sent: Pick<ShopProfile, "name" | "body">;
    request: Promise<boolean>;
  } | null>(null);
  /** Unsaved name/body edits, tied to the file they were typed into. */
  const [draft, setDraft] = useState<{
    readonly path: string;
    readonly name: string;
    readonly body: string;
  } | null>(null);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  /** Tone and capability toggles shown before the server confirms them. */
  const [optimistic, setOptimistic] = useState<(SettingEdit & { readonly path: string }) | null>(
    null,
  );
  const optimisticSeq = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads this scope's Shop Profile from /api/ink/shop-profile on mount or Try again.
  useEffect(() => {
    let active = true;
    void inkJsonRequest(endpoint, undefined, inkApiTarget(environmentId))
      .then(({ ok, status, body }) => {
        const payload = body as ProfileAnswer | null;
        if (!ok || !payload?.profile) {
          throw new Error(payload?.error ?? `Could not load Shop Profile (${status})`);
        }
        if (!active) return;
        confirmed.current = payload;
        setData(payload);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setData(null);
        setError({ kind: "load", detail: formatInkError(err) });
      })
      .finally(() => {
        if (active) setLoadedAttempt(loadAttempt);
      });
    return () => {
      active = false;
    };
  }, [loadAttempt, environmentId, endpoint]);

  const profile = data?.profile ?? null;
  const path = data?.activePath ?? "";
  const current = draft && draft.path === path ? draft : null;
  const name = current?.name ?? profile?.name ?? "";
  const body = current?.body ?? profile?.body ?? "";
  const dirty = profile !== null && (name !== profile.name || body !== profile.body);

  function stopForConflict(latest?: ShopProfilePayload) {
    // Pause writes synchronously, before the next queued blur or toggle can run.
    confirmed.current = null;
    setSavedPath(null);
    setConflict({
      // A different active file can only be reloaded, never overwritten with this draft.
      replacement:
        latest?.profile &&
        latest.activePath === path &&
        typeof latest.version === "string" &&
        latest.version
          ? latest
          : null,
    });
  }

  function request(action?: Record<string, unknown>): Promise<ShopProfilePayload | null> {
    return inkJsonRequest(endpoint, action, target).then(
      (response) => {
        const answer = response.body as ProfileAnswer | null;
        if (response.ok && answer?.profile) return answer;
        if (response.status === 409 && action?.action === "save") {
          stopForConflict(answer?.current);
          return null;
        }
        setError({
          kind: "request",
          detail: answer?.error ?? gt`Request failed (${{ status: response.status }})`,
        });
        return null;
      },
      (err: unknown) => {
        setError({ kind: "request", detail: formatInkError(err) });
        return null;
      },
    );
  }

  async function send(
    queued: QueuedAction,
    replacement?: ShopProfilePayload,
  ): Promise<ShopProfilePayload | null> {
    // Read the version here, after prior writes settle, even before React re-renders.
    const base = replacement ?? confirmed.current;
    if (!base) return null;
    const action = typeof queued === "function" ? queued(base.profile) : queued;
    if (action.action === "save" && (typeof base.version !== "string" || !base.version)) {
      stopForConflict();
      return null;
    }
    // Only saves support a server-side precondition. Keep the freshness check for delete.
    if (action.action === "delete") {
      const latest = await request();
      if (!latest) return null;
      if (!base.version || latest.version !== base.version) {
        stopForConflict();
        return null;
      }
    }
    const payload = await request(
      action.action === "save" ? { ...action, expectedVersion: base.version } : action,
    );
    if (payload) {
      confirmed.current = payload;
      setData(payload);
      refreshParts();
    }
    return payload;
  }

  function post(
    action: QueuedAction,
    replacement?: ShopProfilePayload,
  ): Promise<ShopProfilePayload | null> {
    setPending((count) => count + 1);
    setError(null);
    const run = queue.current.then(() => send(action, replacement));
    queue.current = run;
    void run.finally(() => setPending((count) => count - 1));
    return run;
  }

  /** Commits typed edits; a blur and a Save click in the same gesture share one request. */
  function save(options: { readonly force?: boolean } = {}): Promise<boolean> {
    if (conflict) return Promise.resolve(false);
    const pendingSave = inflightSave.current;
    if (pendingSave && pendingSave.sent.name === name && pendingSave.sent.body === body)
      return pendingSave.request;
    if (!pendingSave && !dirty && !options.force) return Promise.resolve(true);
    const trimmed = name.trim();
    if (!trimmed) {
      setError({ kind: "name", detail: null });
      return Promise.resolve(false);
    }
    const sent = { name, body };
    const request = post({ action: "save", name: trimmed, body }).then((payload) => {
      if (inflightSave.current?.sent !== sent) return false;
      inflightSave.current = null;
      if (!payload) return false;
      setError((current) => (current?.kind === "request" ? null : current));
      // Keep anything typed while the request was in flight.
      setDraft((latest) =>
        latest && (latest.name !== sent.name || latest.body !== sent.body) ? latest : null,
      );
      setSavedPath(payload.activePath);
      return true;
    });
    inflightSave.current = { sent, request };
    return request;
  }

  // Saves target the active profile on the host. Allow typing during ordinary saves only.
  async function replaceProfile(action: Record<string, unknown>) {
    setSwitching(true);
    const ready = action.action === "delete" || (await save());
    if (ready && (await post(action))) {
      setDraft(null);
      setSavedPath(null);
      setOptimistic(null);
    }
    setSwitching(false);
  }

  function onSaveShortcut(event: KeyboardEvent) {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void save();
    }
  }

  function edit(next: { readonly name?: string; readonly body?: string }) {
    setDraft({ path, name: next.name ?? name, body: next.body ?? body });
    setSavedPath(null);
    setError(null);
  }

  /**
   * Shows the toggle at once and rolls it back if the server refuses it. `edit` works out what
   * to send from the confirmed profile, so a refused earlier toggle is not sent again with it.
   */
  function saveSetting(next: SettingEdit, edit?: (saved: ShopProfile) => SettingEdit) {
    const seq = ++optimisticSeq.current;
    setOptimistic((latest) => ({ ...(latest?.path === path ? latest : {}), ...next, path }));
    void post((saved) => ({ action: "save", ...(edit ? edit(saved) : next) })).then((payload) => {
      if (confirmed.current && (!payload || optimisticSeq.current === seq)) setOptimistic(null);
    });
  }

  const overlay = optimistic?.path === path ? optimistic : null;
  const altitude = overlay?.altitude ?? profile?.altitude ?? "adaptive";
  const activeAltitude =
    altitudeOptions.find((option) => option.value === altitude) ?? altitudeOptions[0]!;
  const capabilities = overlay?.capabilities ?? profile?.capabilities ?? [];
  const sourcingRegion = overlay?.sourcingRegion ?? profile?.sourcingRegion ?? null;
  const extraTags = capabilities.filter(
    (tag) => !capabilityOptions.some((option) => option.tag === tag),
  );
  const firstRun = data?.source === "none";
  const profiles = data?.profiles ?? [];
  const usingProjectFile = data?.projectOverridePath != null;
  const selectedId = data?.activeId ?? "";
  const deletable = profiles.length > 1 && !usingProjectFile;
  const status = dirty
    ? gt`Unsaved changes`
    : savedPath === path
      ? gt`Saved · new chats will use it`
      : null;

  async function replaceChanges() {
    if (!conflict?.replacement || !profile) return;
    // Retry only the fields edited here. Leave unrelated changes from the other tab intact.
    const capabilitiesChanged =
      capabilities.length !== profile.capabilities.length ||
      capabilities.some((tag, index) => tag !== profile.capabilities[index]);
    const payload = await post(
      {
        action: "save",
        ...(name !== profile.name ? { name: name.trim() } : {}),
        ...(body !== profile.body ? { body } : {}),
        ...(altitude !== profile.altitude ? { altitude } : {}),
        ...(capabilitiesChanged ? { capabilities } : {}),
        ...(sourcingRegion && sourcingRegion !== profile.sourcingRegion ? { sourcingRegion } : {}),
      },
      conflict.replacement,
    );
    if (!payload) return;
    setDraft(null);
    setOptimistic(null);
    setConflict(null);
    setSavedPath(payload.activePath);
  }

  function toggleCapability(tag: string) {
    const on = !capabilities.includes(tag);
    const toggled = (from: readonly string[]) =>
      on === from.includes(tag)
        ? from
        : on
          ? [...from, tag]
          : from.filter((existing) => existing !== tag);
    saveSetting({ capabilities: toggled(capabilities) }, (saved) => ({
      capabilities: toggled(saved.capabilities),
    }));
  }

  let content: ReactNode;
  if (data === null && (!loading || error !== null)) {
    content = (
      <SettingsRow
        title={gt`Couldn't load your Shop Profile`}
        description={
          <InkErrorDetail detail={error?.detail ?? gt`No answer from this host.`}>
            {gt`Check that this host is running, then try again.`}
          </InkErrorDetail>
        }
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={loading}
            onClick={() => setLoadAttempt((attempt) => attempt + 1)}
          >
            {loading ? <Spinner size="sm" /> : null}
            {gt`Try again`}
          </Button>
        }
      />
    );
  } else if (loading) {
    content = (
      <div aria-busy className="space-y-2 px-3 py-3 sm:px-4">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-8 w-1/2" />
        <Skeleton className="h-40" />
      </div>
    );
  } else if (data === null || profile === null) {
    content = null;
  } else {
    content = (
      <>
        {firstRun ? (
          <>
            {data.presets.map((preset) => (
              <SettingsRow
                key={preset.id}
                title={preset.name}
                description={preset.tagline}
                control={
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    aria-label={gt`Start from ${{ preset: preset.name }}`}
                    onClick={() => void replaceProfile({ action: "create", presetId: preset.id })}
                  >
                    {gt`Use preset`}
                  </Button>
                }
              />
            ))}
            <SettingsRow
              title={gt`Blank profile`}
              control={
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void save({ force: true })}
                >
                  {gt`Start blank`}
                </Button>
              }
            />
          </>
        ) : (
          <SettingsRow
            title={gt`Profile`}
            description={
              usingProjectFile ? gt`Edits update this project’s .ink/shop.md` : undefined
            }
            status={
              usingProjectFile ? (
                <Badge variant="info" size="sm">{gt`Project override`}</Badge>
              ) : undefined
            }
            control={
              <div className="flex w-full min-w-0 flex-wrap items-center gap-1.5 @min-[32rem]/settings-row:w-auto">
                <Select
                  value={selectedId}
                  onValueChange={(value) => {
                    if (value && value !== selectedId)
                      void replaceProfile({ action: "switch", id: value });
                  }}
                >
                  <SelectTrigger
                    className="min-w-0 flex-1 basis-40 @min-[32rem]/settings-row:w-56 @min-[32rem]/settings-row:flex-none"
                    aria-label={gt`Active Shop Profile`}
                    disabled={busy || profiles.length < 2}
                  >
                    <SelectValue className="my-1 wrap-anywhere whitespace-normal">
                      {profiles.find((entry) => entry.id === selectedId)?.name ?? profile.name}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {profiles.map((entry) => (
                      <SelectItem key={entry.id} value={entry.id}>
                        {entry.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Menu>
                  <MenuTrigger
                    disabled={busy}
                    render={
                      <Button size="sm" variant="outline" aria-label={gt`New Shop Profile`} />
                    }
                  >
                    <PlusIcon />
                    {gt`New`}
                  </MenuTrigger>
                  <MenuPopup align="end" width="content">
                    <MenuGroup>
                      <MenuGroupLabel>{gt`Start from a preset`}</MenuGroupLabel>
                      {data.presets.map((preset) => (
                        <MenuItem
                          key={preset.id}
                          onClick={() =>
                            void replaceProfile({ action: "create", presetId: preset.id })
                          }
                        >
                          <span className="flex min-w-0 flex-col">
                            <MenuItemLabel>{preset.name}</MenuItemLabel>
                            <span className="wrap-anywhere text-xs text-muted-foreground">
                              {preset.tagline}
                            </span>
                          </span>
                        </MenuItem>
                      ))}
                    </MenuGroup>
                    <MenuSeparator />
                    <MenuItem
                      onClick={() => void replaceProfile({ action: "create", name: gt`New Shop` })}
                    >
                      <MenuItemLabel>{gt`Blank profile`}</MenuItemLabel>
                    </MenuItem>
                  </MenuPopup>
                </Menu>
                {deletable ? (
                  <Menu>
                    <MenuTrigger
                      disabled={busy}
                      render={
                        <Button
                          size="icon-sm"
                          variant="ghost-muted"
                          aria-label={gt`Delete Shop Profile`}
                        />
                      }
                    >
                      <Trash2Icon />
                    </MenuTrigger>
                    <MenuPopup align="end" width="content">
                      <MenuItem
                        variant="destructive"
                        onClick={() => void replaceProfile({ action: "delete", id: selectedId })}
                      >
                        <MenuItemLabel>{gt`Delete ${{ name: profile.name }}`}</MenuItemLabel>
                        <MenuItemDetail>{`${selectedId}.md`}</MenuItemDetail>
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                ) : null}
              </div>
            }
          />
        )}

        <SettingsRow
          title={gt`Profile name`}
          control={
            <Input
              disabled={switching}
              readOnly={conflict !== null}
              value={name}
              onChange={(event) => edit({ name: event.target.value })}
              onBlur={() => void save()}
              onKeyDown={(event) => {
                onSaveShortcut(event);
                if (event.key === "Enter") void save();
              }}
              aria-label={gt`Profile name`}
              className="min-w-0 @min-[32rem]/settings-row:w-72 @min-[44rem]/settings-row:w-[28rem]"
              maxLength={120}
            />
          }
        />

        <SettingsRow
          title={gt`How Ink talks to you`}
          description={activeAltitude.description}
          control={
            <ToggleGroup
              disabled={locked}
              aria-label={gt`How Ink talks to you`}
              variant="segmented"
              className="max-w-full flex-wrap"
              value={[altitude]}
              onValueChange={(next) => {
                const value = next[0];
                if (
                  (value === "adaptive" || value === "guided" || value === "direct") &&
                  value !== altitude
                ) {
                  saveSetting({ altitude: value });
                }
              }}
            >
              {altitudeOptions.map((option) => (
                <Toggle key={option.value} value={option.value}>
                  <span className={option.value === altitude ? undefined : SEGMENT_REST_TEXT}>
                    {option.label}
                  </span>
                </Toggle>
              ))}
            </ToggleGroup>
          }
        />

        <SettingsRow title={gt`In-house capabilities`} description={gt`Choose what you can make`}>
          <div
            className="mt-3 flex flex-wrap gap-1.5 pb-3.5"
            role="group"
            aria-label={gt`In-house capabilities`}
          >
            {[...capabilityOptions, ...extraTags.map((tag) => ({ tag, label: tag }))].map(
              ({ tag, label }) => (
                <ChipToggle
                  variant="pill"
                  className="h-auto min-h-7 max-w-full wrap-anywhere whitespace-normal sm:h-auto sm:min-h-6"
                  size="xs"
                  disabled={locked}
                  key={tag}
                  pressed={capabilities.includes(tag)}
                  onPressedChange={() => toggleCapability(tag)}
                >
                  {capabilities.includes(tag) ? (
                    <CheckIcon className="size-3.5 text-primary" />
                  ) : (
                    <PlusIcon className="size-3.5" />
                  )}
                  {label}
                </ChipToggle>
              ),
            )}
          </div>
        </SettingsRow>

        {sourcingRegion !== null ? (
          <SettingsRow
            title={gt`Sourcing region`}
            control={
              <ToggleGroup
                disabled={locked}
                aria-label={gt`Sourcing region`}
                variant="segmented"
                className="max-w-full flex-wrap"
                value={[sourcingRegion]}
                onValueChange={(next) => {
                  const value = next[0];
                  if (isSourcingRegion(value) && value !== sourcingRegion) {
                    saveSetting({ sourcingRegion: value });
                  }
                }}
              >
                {regionOptions.map((option) => (
                  <Toggle key={option.value} value={option.value}>
                    <span
                      className={option.value === sourcingRegion ? undefined : SEGMENT_REST_TEXT}
                    >
                      {option.label}
                    </span>
                  </Toggle>
                ))}
              </ToggleGroup>
            }
          />
        ) : null}

        <SettingsRow
          title={<label htmlFor="ink-shop-profile-body">{gt`Shop memory`}</label>}
          description={
            <span id="ink-shop-memory-hint">
              {gt`Machines, stock and preferred vendors`} · {gt`Read at each chat’s start`}
            </span>
          }
        >
          <div className="mt-3 space-y-2 pb-3.5">
            <Textarea
              disabled={switching}
              readOnly={conflict !== null}
              id="ink-shop-profile-body"
              value={body}
              onChange={(event) => edit({ body: event.target.value })}
              onBlur={() => void save()}
              onKeyDown={onSaveShortcut}
              aria-describedby="ink-shop-memory-hint"
              rows={6}
              spellCheck={false}
              className="[&_textarea]:max-h-[70vh]"
            />
            <div className="flex flex-wrap items-center justify-end gap-2">
              {status ? (
                <span aria-live="polite" className="text-xs text-muted-foreground">
                  {status}
                </span>
              ) : null}
              <Button
                size="sm"
                variant={dirty ? "default" : "outline"}
                disabled={!dirty || busy}
                aria-keyshortcuts="Control+S Meta+S"
                onClick={() => void save()}
              >
                {gt`Save`}
              </Button>
            </div>
          </div>
        </SettingsRow>

        {conflict ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 px-3 py-3 text-xs sm:px-4">
            <span className="flex-1 text-destructive-foreground">
              {conflict.replacement ? (
                <T>The file changed on disk while you were editing. Saving replaces that change.</T>
              ) : (
                gt`Not saved · ${{ error: data.version ? gt`Has conflicts` : gt`Read-only` }}`
              )}
            </span>
            <Button
              size="sm-multiline"
              variant="outline"
              disabled={pending > 0}
              onClick={() => {
                setDraft(null);
                setOptimistic(null);
                setConflict(null);
                setLoadAttempt((attempt) => attempt + 1);
              }}
            >
              <T>Load the file and drop my changes</T>
            </Button>
            {conflict.replacement ? (
              <Button
                size="sm-multiline"
                variant="destructive"
                disabled={pending > 0 || !name.trim()}
                onClick={() => void replaceChanges()}
              >
                <T>Replace existing</T>
              </Button>
            ) : null}
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="px-3 pb-3 text-xs text-destructive-foreground sm:px-4">
            {error.kind === "name" ? (
              gt`Give the profile a name before saving.`
            ) : (
              <InkErrorDetail detail={error.detail}>
                {gt`Couldn't save your Shop Profile. Try again.`}
              </InkErrorDetail>
            )}
          </p>
        ) : null}
      </>
    );
  }

  return (
    <SettingsSection
      id="shop-profile"
      title={gt`Shop Profile`}
      description={firstRun ? gt`Choose a preset to customize` : undefined}
    >
      {content}
    </SettingsSection>
  );
}
