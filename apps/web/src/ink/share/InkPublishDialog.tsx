import { formatBytes } from "@t3tools/shared/formatBytes";
import { isInkProjectName } from "@t3tools/shared/inkProjectLinks";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { CheckIcon, CopyIcon, ExternalLinkIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useEffectEvent, useId, useState, type ReactNode } from "react";

import { useInkSignIn } from "../../components/account/useInkSignIn";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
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
import { Radio, RadioGroup } from "../../components/ui/radio-group";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Spinner } from "../../components/ui/spinner";
import { Textarea } from "../../components/ui/textarea";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import type { InkApiTarget } from "../inkApi";
import { openExternalUrl } from "../inkBuyHelpers";
import { askToOpenInkProject } from "./inkOpenProject";
import {
  asksVisibility,
  publishDestination,
  publishDraft,
  publishRequest,
  readyToPublish,
  refusalStands,
  type PendingRefusal,
  type PublishDraft,
} from "./inkPublish.logic";
import {
  chooseInkUsername,
  previewInkPublish,
  publishInkProject,
  setUpInkProjectGit,
  type InkPublishAnswer,
  type InkPublishPreview,
  type InkPublishRefusal,
  type InkPublishResult,
  type InkVisibility,
} from "./inkPublishApi";
import { ALL_RIGHTS_RESERVED, LEFT_OUT, LICENSES, SECRET_KINDS } from "./inkPublishWords";

const pageName = (project: { readonly owner: string; readonly name: string }) =>
  `${project.owner}/${project.name}`;

type Dialogs = {
  readonly target: InkApiTarget | null;
  readonly onClose: () => void;
};

/** Publishes the open project to its page on Ink Cloud, showing exactly what goes before it does. */
export function InkPublishDialog({ open, ...props }: Dialogs & { readonly open: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => void (next || busy || props.onClose())}>
      <DialogPopup data-ink-solid-surface="" className="sm:max-w-lg">
        {open ? <PublishForm {...props} busy={busy} onBusyChange={setBusy} /> : null}
      </DialogPopup>
    </Dialog>
  );
}

/** One look at the project, one draft over it, and at most one refusal about the two. */
function PublishForm({
  target,
  busy,
  onBusyChange,
  onClose,
}: Dialogs & { readonly busy: boolean; readonly onBusyChange: (busy: boolean) => void }) {
  const gt = useGT();
  const m = useMessages();
  const [preview, setPreview] = useState<InkPublishPreview | null>(null);
  const [edits, setEdits] = useState<Partial<PublishDraft>>({});
  const [pending, setPending] = useState<PendingRefusal | null>(null);
  const [result, setResult] = useState<PublishedResult | null>(null);

  const draft = preview && publishDraft(preview, edits);
  const to = preview && draft && publishDestination(preview, draft.after);
  const edit = (change: Partial<PublishDraft>) => setEdits({ ...edits, ...change });
  /** What is on screen, which is all a refusal can be about. */
  const now = { digest: preview?.digest ?? "", name: draft?.name ?? "" };
  const refuse = (refusal: InkPublishRefusal, digest?: string) =>
    setPending({ ...refusal, name: now.name, digest: digest ?? now.digest });

  const show = (answer: InkPublishAnswer<InkPublishPreview>) => {
    if (answer.ok) setPreview(answer.value);
    else refuse(answer.refusal);
    return answer.ok ? answer.value : null;
  };
  const look = async () => show(await previewInkPublish(target));
  const showFirst = useEffectEvent(show);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the project's files from its server when the dialog opens
  useEffect(() => {
    void previewInkPublish(target).then((answer) => showFirst(answer));
  }, [target]);

  const run = async (work: () => Promise<unknown>) => {
    if (busy) return;
    onBusyChange(true);
    await work();
    onBusyChange(false);
  };
  const setUpGit = async () => {
    const done = await setUpInkProjectGit(target);
    if (done.ok) await look();
    else refuse(done.refusal);
  };
  const saveUsername = async () => {
    if (!preview || !draft?.username.trim()) return;
    const answer = await chooseInkUsername(target, draft.username.trim());
    if (answer.ok) {
      setPreview({ ...preview, me: answer.value });
      setPending(null);
    } else if (answer.refusal.code !== "username-set") refuse(answer.refusal);
    // Chosen on another computer since this opened.
    else await look();
  };
  const publish = async (accept?: string) => {
    if (!preview || !draft || !to) return;
    const firstMessage = gt`First release`;
    const answer = await publishInkProject(
      target,
      publishRequest(preview, draft, to, { firstMessage, ...(accept ? { accept } : {}) }),
    );
    const back = to.kind === "release" && to.project.visibility === null;
    if (answer.ok) return setResult({ ...answer.value, back });
    const { refusal } = answer;
    const { code } = refusal;
    if (code === "username-required")
      setPreview({ ...preview, me: { ...preview.me, username: null } });
    // Going public shows every release again, and an old one can't be edited.
    if (code === "secrets" && back) return refuse({ ...refusal, code: "secrets-before" });
    const forkRefused = code === "invalid" && to.kind === "fork";
    if (code !== "review-changed" && code !== "stale" && !forkRefused) return refuse(refusal);
    // Something moved since the last look: show it as it is now, and say what did.
    const fresh = await look();
    if (!fresh) return;
    const { digest } = fresh;
    if (forkRefused && !fresh.project) return refuse({ code: "origin-gone", error: "" }, digest);
    const next = publishDestination(fresh, draft.after);
    if (code === "stale" && next.kind === "release" && next.ask) return setPending(null);
    const taken = code === "stale" && refusal.project !== undefined;
    refuse(taken ? { ...refusal, code: "name-taken" } : refusal, digest);
  };

  if (result) return <Published result={result} onClose={onClose} />;

  const invited = preview?.me.canPublish !== false;
  let refusal: InkPublishRefusal | null = null;
  if (!invited) refusal = { code: "not-a-publisher", error: "" };
  else if (pending && refusalStands(pending, now)) refusal = pending;
  else if (to?.kind === "release" && to.ask)
    refusal = { code: to.ask, error: "", project: to.project };

  const ways: Way[] = [];
  if (refusal?.code === "no-git")
    ways.push({ label: gt`Set up Git here`, onClick: () => run(setUpGit) });
  else if (refusal && !preview && refusal.code !== "not-available")
    ways.push({ label: gt`Try again`, onClick: () => run(look) });
  if (refusal?.accept) {
    const { accept } = refusal;
    ways.push(
      { label: gt`Check the files again`, onClick: () => run(look) },
      { label: gt`They’re harmless, publish`, onClick: () => run(() => publish(accept)) },
    );
  }
  if (refusal?.project) {
    const after = refusal.project;
    const { owner, name: project, latest: release } = after;
    if (refusal.code === "newer-release")
      ways.push({
        label: gt`Open release ${{ release }}`,
        onClick: () => {
          onClose();
          askToOpenInkProject({ owner, project, release });
        },
      });
    ways.push({
      label: gt`Make mine release ${{ release: release + 1 }}`,
      onClick: () => {
        edit({ after });
        setPending(null);
      },
    });
  }

  if (!preview || !draft || !to || !invited)
    return (
      <>
        <DialogHeader>
          <DialogTitle>{gt`Publish project`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {refusal ? (
            <Refusal refusal={refusal} ways={ways} busy={busy} />
          ) : (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner size="sm" /> {gt`Looking at the project’s files…`}
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </>
    );

  const { me, imports, models } = preview;
  const { used, limit } = me.privateProjects;
  const release = to.kind === "release" ? to.project : null;
  const ready = readyToPublish(preview, draft, to);
  const name = draft.name.trim();
  const named = isInkProjectName("me", name);
  const license = LICENSES.find((entry) => entry.id === draft.license);
  const licenses = [...(license ? [] : [draft.license]), ...LICENSES.map((entry) => entry.id)];
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void run(publish);
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {release
            ? gt`Publish a new release`
            : to.kind === "fork"
              ? gt`Publish a fork`
              : gt`Publish project`}
        </DialogTitle>
        <DialogDescription className="wrap-anywhere">
          {to.kind === "release"
            ? gt`This adds release ${{ release: to.project.latest + 1 }} to ${{ project: pageName(to.project) }}.`
            : to.kind === "fork"
              ? gt`This makes your own project, forked from ${{ project: `${to.from.owner}/${to.from.project}` }} release ${{ release: to.from.release }}.`
              : to.gone
                ? gt`This folder came from ${{ project: `${to.gone.owner}/${to.gone.project}` }}, which isn’t there for you any more. This makes a new project that doesn’t link back to it.`
                : gt`This makes a page with the 3D model, its files and its releases.`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {imports.length > 0 ? (
          <Alert variant="warning" controlAlignment="first-line">
            <TriangleAlertIcon aria-hidden />
            <AlertTitle>{gt`This design won’t build anywhere else`}</AlertTitle>
            <AlertDescription className="wrap-anywhere">
              <ul className="max-h-32 list-none space-y-0.5 overflow-y-auto">
                {imports.map(({ path, spec }) => (
                  <li key={`${path}\0${spec}`}>
                    {gt`${{ path }} uses ${{ spec }}, which isn’t published with it.`}
                  </li>
                ))}
              </ul>
              <p>
                {gt`Copy each file into the project and import it from there. Import a catalog part by its “parts/” path.`}
              </p>
            </AlertDescription>
          </Alert>
        ) : null}
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
          {me.username === null ? (
            <Text
              autoFocus
              label={gt`Your username`}
              value={draft.username}
              hint={gt`It’s in the address of everything you publish, and can’t be changed later.`}
              onChange={(username) => edit({ username: username.toLowerCase() })}
              button={{ label: gt`Use this name`, onClick: () => run(saveUsername) }}
            />
          ) : null}
          {release ? (
            <Text
              autoFocus
              rows={2}
              label={gt`What changed?`}
              value={draft.message}
              onChange={(message) => edit({ message })}
            />
          ) : (
            <>
              <Text label={gt`Title`} value={draft.title} onChange={(title) => edit({ title })} />
              <Text
                label={gt`Address`}
                value={draft.name}
                invalid={!named}
                hint={
                  named
                    ? `${preview.host}/${me.username ?? "…"}/${name}`
                    : gt`Use letters, digits, dots, dashes and underscores, starting with a letter or digit.`
                }
                onChange={(value) => edit({ name: value })}
              />
              <Text
                rows={2}
                label={gt`Description`}
                value={draft.description}
                onChange={(description) => edit({ description })}
              />
              <Choice
                label={gt`License`}
                value={draft.license}
                options={licenses}
                nameOf={(id) => (id === ALL_RIGHTS_RESERVED ? gt`All rights reserved` : id)}
                hint={license && m(license.about)}
                onChange={(value) => edit({ license: value })}
              />
            </>
          )}
          {asksVisibility(to) ? (
            <RadioGroup
              aria-label={gt`Who can see it`}
              value={draft.visibility}
              onValueChange={(next) =>
                edit({ visibility: next === "private" ? "private" : "public" })
              }
            >
              <RadioRow
                value="public"
                label={gt`Public`}
                about={
                  release
                    ? gt`Anyone can see it, open it and publish a fork. That includes its earlier releases.`
                    : gt`Anyone can see it, open it and publish a fork.`
                }
              />
              <RadioRow
                value="private"
                disabled={used >= limit}
                label={gt`Private`}
                about={
                  used < limit
                    ? gt`Only you can see it.`
                    : limit === 0
                      ? gt`Your plan has no private projects.`
                      : gt`Your plan’s private projects are all used (${{ used }} of ${{ limit }}).`
                }
              />
            </RadioGroup>
          ) : null}
          {models.length > 1 ? (
            <Choice
              label={gt`Main model`}
              value={draft.file}
              options={models}
              onChange={(file) => edit({ file })}
            />
          ) : null}
        </fieldset>
        <PublishedFiles preview={preview} />
      </DialogPanel>
      {/* Below the scrolling part, so an answer to the button is seen beside it. */}
      {refusal ? (
        <div className="shrink-0 px-6 pt-1 pb-5">
          <Refusal refusal={refusal} ways={ways} busy={busy} />
        </div>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" disabled={busy || !ready}>
          {busy ? <Spinner size="xs" /> : null}
          {release ? gt`Publish release ${{ release: release.latest + 1 }}` : gt`Publish`}
        </Button>
      </DialogFooter>
    </form>
  );
}

interface Way {
  readonly label: string;
  readonly onClick: () => unknown;
}

/** What went wrong, what to do about it, and the ways on. */
function Refusal(props: {
  readonly refusal: InkPublishRefusal;
  readonly ways: readonly Way[];
  readonly busy: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { signIn, startingSignIn } = useInkSignIn();
  const { code, error, project, findings } = props.refusal;
  const named = project ? pageName(project) : "";
  const ways = ["signed-out", "unauthorized"].includes(code)
    ? [{ label: gt`Sign in`, onClick: signIn }, ...props.ways]
    : props.ways;
  const sentences: Readonly<Record<string, string>> = {
    "signed-out": gt`Sign in to your Ink Account to publish.`,
    unauthorized: gt`Your Ink Account sign-in expired. Sign in again to publish.`,
    "not-a-publisher": gt`Publishing is open to invited accounts for now. You can still create an unlisted link from Share.`,
    "not-available": gt`This Ink Cloud doesn’t take projects yet. You can still create an unlisted link from Share.`,
    "no-git": gt`Ink Build publishes the files Git sees, and this folder isn’t under Git yet. Setting it up adds a .gitignore and saves the files as a first commit.`,
    "no-model": gt`There is no .ink model here to publish. Save one in the project, then try again.`,
    "git-unreadable": gt`Git couldn’t list this folder’s files, so there is nothing to show or publish. Check that Git is installed and works here, then try again.`,
    "review-changed": gt`This project changed after this list was made. It’s up to date now: check it, then publish.`,
    "username-required": gt`Choose a username first. It’s part of your project’s address.`,
    "username-taken": gt`That username is taken. Try another one.`,
    secrets: gt`These look like secrets. Take them out of the files and check again, or publish if they’re harmless.`,
    "secrets-before": gt`These look like secrets, in these files or in an earlier release that becomes public again with them. Publish only if they’re harmless or no longer work.`,
    "private-limit": gt`Your plan has no room for another private project. Publish it publicly, or change your plan in Settings.`,
    "daily-limit": gt`Your account has published all it can today. Try again tomorrow.`,
    quota: gt`Your account’s storage is full. Delete a project you no longer need on Ink Cloud, or change your plan in Settings.`,
    "name-taken": gt`You already have a project at ${{ project: named }}. Change the address, or publish this as its next release.`,
    "newer-release": gt`${{ project: named }} has a newer release than this folder: release ${{ release: project?.latest ?? 0 }}. Open it to compare, or publish yours after it.`,
    "origin-gone": gt`The project yours came from can’t be read any more. Publish again to put yours online without crediting it.`,
    invalid: gt`Ink Cloud couldn’t take this: ${{ reason: error }}`,
    stale: gt`This project’s settings changed on Ink Cloud since this folder last saw it. Go on if you still want to publish.`,
  };
  return (
    <Alert
      variant={code === "review-changed" || code === "origin-gone" ? "info" : "error"}
      controlAlignment="first-line"
    >
      <TriangleAlertIcon aria-hidden />
      <AlertDescription className="wrap-anywhere">
        <p>{sentences[code] ?? error}</p>
        {findings ? (
          <ul className="max-h-32 list-none space-y-0.5 overflow-y-auto">
            {findings.map(({ path, line, kind }) => (
              <li key={`${path}:${line}:${kind}`}>
                {gt`${{ path }}, line ${{ line }}: ${{ kind: m(SECRET_KINDS[kind] ?? kind) }}`}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex flex-wrap gap-2 empty:hidden">
          {ways.map(({ label, onClick }) => (
            <Button
              key={label}
              type="button"
              size="xs"
              variant="outline"
              disabled={props.busy || startingSignIn}
              onClick={() => void onClick()}
            >
              {label}
            </Button>
          ))}
        </div>
      </AlertDescription>
    </Alert>
  );
}

interface FieldProps {
  readonly label: string;
  readonly value: string;
  readonly hint?: string | undefined;
  readonly onChange: (value: string) => void;
}

function Field({
  label,
  hint,
  children,
}: Pick<FieldProps, "label" | "hint"> & {
  readonly children: (ids: { id: string; "aria-describedby": string | undefined }) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children({ id, "aria-describedby": hint ? `${id}-hint` : undefined })}
      {hint ? (
        <p id={`${id}-hint`} className="text-xs wrap-anywhere text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function Text({
  label,
  hint,
  onChange,
  rows,
  invalid = false,
  button,
  ...input
}: FieldProps & {
  readonly rows?: number;
  readonly invalid?: boolean;
  readonly autoFocus?: boolean;
  /** Sends this field alone, as Enter in it does. */
  readonly button?: Way;
}) {
  return (
    <Field label={label} hint={hint}>
      {(ids) =>
        rows ? (
          <Textarea
            {...input}
            {...ids}
            rows={rows}
            onChange={(event) => onChange(event.currentTarget.value)}
          />
        ) : (
          <div className="flex gap-2">
            <Input
              {...input}
              {...ids}
              focusRing="single"
              autoComplete="off"
              aria-invalid={invalid}
              onChange={(event) => onChange(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || !button) return;
                event.preventDefault();
                button.onClick();
              }}
            />
            {button ? (
              <Button
                type="button"
                variant="outline"
                disabled={input.value.trim() === ""}
                onClick={() => void button.onClick()}
              >
                {button.label}
              </Button>
            ) : null}
          </div>
        )
      }
    </Field>
  );
}

function Choice({
  label,
  value,
  hint,
  onChange,
  options,
  nameOf,
}: FieldProps & {
  readonly options: readonly string[];
  readonly nameOf?: (option: string) => string;
}) {
  return (
    <Field label={label} hint={hint}>
      {(ids) => (
        <Select value={value} onValueChange={(next) => next && onChange(next)}>
          <SelectTrigger {...ids}>
            <SelectValue>{nameOf?.(value) ?? value}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {options.map((option) => (
              <SelectItem key={option} value={option}>
                {nameOf?.(option) ?? option}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      )}
    </Field>
  );
}

function RadioRow({
  label,
  about,
  ...radio
}: {
  readonly value: InkVisibility;
  readonly label: string;
  readonly about: string;
  readonly disabled?: boolean;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 text-sm">
      <Radio {...radio} className="mt-0.5" />
      <span className="flex min-w-0 flex-col">
        <span className="font-medium">{label}</span>
        <span className="text-xs text-muted-foreground">{about}</span>
      </span>
    </label>
  );
}

/** Every file that goes, then every one that stays and why. */
function PublishedFiles({ preview }: { readonly preview: InkPublishPreview }) {
  const gt = useGT();
  const m = useMessages();
  const { files, leftOut } = preview;
  const count = files.length;
  const size = formatBytes(files.reduce((total, file) => total + file.bytes, 0));
  return (
    <section className="space-y-1.5 text-xs">
      <h3 className="text-sm font-medium">
        {gt`${plural({ count }, { one: part`${{ count }} file goes online`, other: part`${{ count }} files go online` })} (${{ size }})`}
      </h3>
      <div
        role="region"
        tabIndex={0}
        aria-label={gt`Files`}
        className="max-h-44 overflow-y-auto rounded-md border border-border/80 bg-muted/40 px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <FileRows rows={files.map((file) => [file.path, formatBytes(file.bytes)])} />
        {leftOut.length > 0 ? (
          <>
            <h4 className="mt-3 mb-1 font-medium">
              <T>Left out</T>
            </h4>
            <div className="text-muted-foreground">
              <FileRows
                rows={leftOut.map(({ path, reason }) => [path, m(LEFT_OUT[reason] ?? reason)])}
              />
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}

function FileRows({ rows }: { readonly rows: ReadonlyArray<readonly [string, string]> }) {
  return (
    <ul className="space-y-0.5">
      {rows.map(([path, note]) => (
        <li key={path} className="flex justify-between gap-3">
          <span className="min-w-0 wrap-anywhere">{path}</span>
          <span className="shrink-0 tabular-nums text-muted-foreground">{note}</span>
        </li>
      ))}
    </ul>
  );
}

/** `back`: it was unpublished before this. */
type PublishedResult = InkPublishResult & { readonly back: boolean };

function Published({
  result,
  onClose,
}: {
  readonly result: PublishedResult;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [copied, setCopied] = useState(false);
  const { project, release, created, remembered, back } = result;
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {created
            ? gt`Release ${{ release: release.n }} is online`
            : back
              ? gt`Release ${{ release: release.n }} is online again`
              : gt`Nothing changed since release ${{ release: release.n }}`}
        </DialogTitle>
        <DialogDescription>
          {!created && !back
            ? gt`These files are already the latest release, so no new one was made.`
            : project.visibility === "private"
              ? gt`Only you can see this page. The 3D view appears on it once it’s built.`
              : back
                ? gt`Anyone can see this project again, with its earlier releases.`
                : gt`The 3D view appears on the page once it’s built.`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <p
          data-ink-publish-url=""
          className="select-all wrap-anywhere rounded-md border border-border/80 bg-muted/50 px-3 py-2 text-sm"
        >
          {project.url}
        </p>
        {remembered ? null : (
          <Alert variant="warning">
            <TriangleAlertIcon aria-hidden />
            <AlertDescription>
              {gt`Ink Build couldn’t save this address in the project’s folder. Next time, publish to the same address and it will offer to add a release.`}
            </AlertDescription>
          </Alert>
        )}
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          <T>Done</T>
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            void writeTextToClipboard(project.url).then(setCopied, () => setCopied(false));
          }}
        >
          {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
          {copied ? gt`Copied` : gt`Copy link`}
        </Button>
        <Button type="button" onClick={() => openExternalUrl(project.url)}>
          <ExternalLinkIcon aria-hidden />
          <T>Open page</T>
        </Button>
      </DialogFooter>
    </>
  );
}
