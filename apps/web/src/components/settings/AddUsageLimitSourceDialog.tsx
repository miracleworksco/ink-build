import type { EnvironmentId, SecretReference, UnifiedSettings } from "@t3tools/contracts";
import { parseUrl } from "@t3tools/shared/url";
import { T, useGT, Var } from "gt-react";
import { useId, useState } from "react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { sourceIdFromUrl } from "./AddUsageLimitSourceDialog.logic";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { Label } from "../ui/label";

/** Send the management key once to server secret storage; settings retain only a redaction marker. */
export function AddUsageLimitSourceDialog({
  open,
  onOpenChange,
  environmentId,
  environmentLabel,
  sources,
  kind = "cliproxy",
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly kind?: "cliproxy" | "http";
  readonly sources: UnifiedSettings["usageLimitSources"];
}) {
  const gt = useGT();
  const formId = useId();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "failed">("idle");
  const saving = saveState === "saving";
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const secretSources = useSecretSources(environmentId);
  const [keyDraft, setKeyDraft] = useState<string | SecretReference>("");
  const [keyValid, setKeyValid] = useState(true);
  const managementKey = typeof keyDraft === "string" ? keyDraft.trim() : keyDraft;
  const trimmedUrl = url.trim();
  const http = kind === "http";
  const endpoint = parseUrl(trimmedUrl);
  const urlError =
    !endpoint || !/^https?:$/.test(endpoint.protocol)
      ? gt`Enter a full HTTP or HTTPS URL, including the protocol.`
      : endpoint.username || endpoint.password
        ? gt`Remove the username and password from the URL.`
        : null;
  const showUrlError = trimmedUrl !== "" && urlError !== null;
  const canSave = keyValid && !urlError && (http || managementKey !== "");

  const reset = () => {
    setSaveState("idle");
    setLabel("");
    setUrl("");
    setKeyDraft("");
    setKeyValid(true);
  };

  const save = () => {
    if (!canSave || saving) return;
    setSaveState("saving");
    const id = sourceIdFromUrl(trimmedUrl, sources, kind);
    updateSettings(
      {
        usageLimitSources: {
          [id]: {
            kind,
            ...(label.trim() ? { label: label.trim() } : {}),
            url: trimmedUrl,
            managementKey,
            enabled: true,
          },
        },
      },
      {
        onSaved: () => {
          reset();
          onOpenChange(false);
        },
        onFailed: () => {
          setSaveState("failed");
        },
      },
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (saving) return;
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogPopup className="max-w-md" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>
            {http ? <T>Add an HTTP quota source</T> : <T>Add a CLIProxyAPI hub</T>}
          </DialogTitle>
          <DialogDescription>
            {http ? (
              <T>
                Read quotas from an endpoint on <Var>{environmentLabel}</Var>.
              </T>
            ) : (
              <T>
                Show usage limits for pooled Codex, Claude, and Grok accounts on{" "}
                <Var>{environmentLabel}</Var>. The key stays on that server.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="usage-source-url">
                {http ? <T>Endpoint URL</T> : <T>Hub URL</T>}
              </Label>
              <Input
                id="usage-source-url"
                disabled={saving}
                placeholder={http ? "https://example.com/quota" : "https://hub.example.ts.net:8318"}
                inputMode="url"
                spellCheck={false}
                aria-invalid={showUrlError}
                aria-describedby={showUrlError ? "usage-source-url-error" : undefined}
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                autoFocus
              />
              {showUrlError ? (
                <p
                  id="usage-source-url-error"
                  role="status"
                  className="text-xs text-error-foreground"
                >
                  {urlError}
                </p>
              ) : null}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="usage-source-key">
                {http ? <T>Bearer token (optional)</T> : <T>Management key</T>}
              </Label>
              <SecretSourceInput
                id="usage-source-key"
                disabled={saving}
                aria-label={http ? gt`Bearer token (optional)` : gt`Management key`}
                value={keyDraft}
                sources={secretSources}
                environmentId={environmentId}
                onChange={(event) => setKeyDraft(event.target.value)}
                onSecretChange={(secret) => setKeyDraft(secret ?? "")}
                onValidityChange={setKeyValid}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="usage-source-label">
                <T>Label (optional)</T>
              </Label>
              <Input
                id="usage-source-label"
                disabled={saving}
                dir="auto"
                placeholder={gt`Defaults to the source URL`}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </div>
            {saveState === "failed" ? (
              <p role="alert" className="text-xs text-error-foreground">
                <T>Could not save this source. Your changes are still here. Try again.</T>
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button
            variant="outline"
            disabled={saving}
            onClick={() => {
              reset();
              onOpenChange(false);
            }}
          >
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} disabled={!canSave || saving}>
            {saving ? <T>Saving…</T> : http ? <T>Add source</T> : <T>Add hub</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
