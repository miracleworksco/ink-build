import { useGT } from "gt-react";
import { useEffect, useState, type ReactNode } from "react";

import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { inkJsonRequest, sameInkApiTarget, type InkApiTarget } from "./inkApi";
import { useInkViewerStore } from "./viewer/viewerStore";

/**
 * What a project with no Ink model can start from: the STEP files in it, else `children`. Opening
 * one has Ink write an editable model beside the file, which the viewer then shows.
 */
export function InkStepFiles({
  onOpenModel,
  children,
}: {
  readonly onOpenModel: (file: string) => void;
  readonly children: ReactNode;
}) {
  const target = useInkViewerStore((state) => state.activeTarget);
  return (
    <StepFiles
      key={`${target?.environmentId}:${target?.projectId}`}
      target={target}
      onOpenModel={onOpenModel}
    >
      {children}
    </StepFiles>
  );
}

function StepFiles({
  target,
  onOpenModel,
  children,
}: {
  readonly target: InkApiTarget | null;
  readonly onOpenModel: (file: string) => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [names, setNames] = useState<readonly string[] | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads the project folder's STEP files from the server while this is on screen.
  useEffect(() => {
    const abort = new AbortController();
    void inkJsonRequest("/api/ink/step", undefined, target, { signal: abort.signal })
      .then(
        ({ body }) => body?.names,
        () => null,
      )
      .then((found) => {
        if (!abort.signal.aborted)
          setNames(Array.isArray(found) ? found.filter((name) => typeof name === "string") : []);
      });
    return () => abort.abort();
  }, [target]);

  const open = async (name: string) => {
    setOpening(name);
    setFailed(null);
    const answer = await inkJsonRequest("/api/ink/step", { name }, target).catch(() => null);
    setOpening(null);
    // Another project may be on the stage by now.
    if (!sameInkApiTarget(useInkViewerStore.getState().activeTarget, target)) return;
    if (answer?.ok && typeof answer.body?.file === "string") onOpenModel(answer.body.file);
    else setFailed(name);
  };

  // Nothing until the folder has answered, so the other suggestions never flash first.
  if (names === null) return null;
  if (names.length === 0) return children;
  return (
    <div className="flex max-h-48 w-full flex-col items-center gap-2 overflow-y-auto scrollbar-gutter-both">
      {names.map((name) => (
        <Button
          key={name}
          size="sm"
          variant="outline"
          className="h-auto min-h-8 max-w-full shrink-0 whitespace-normal wrap-anywhere"
          disabled={opening !== null}
          onClick={() => void open(name)}
        >
          {opening === name ? <Spinner className="size-3" /> : null}
          {opening === name ? gt`Opening ${{ name }}…` : gt`Open ${{ name }}`}
        </Button>
      ))}
      {failed ? (
        <span role="alert" className="text-xs text-muted-foreground">
          {gt`Ink can't turn ${{ name: failed }} into an editable model by itself. Ask the bot to work from it.`}
        </span>
      ) : null}
    </div>
  );
}
