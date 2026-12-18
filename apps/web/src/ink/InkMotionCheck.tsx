import { useGT } from "gt-react";
import { MoveIcon } from "lucide-react";
import { ThreadDetailsControl } from "../components/chat/ThreadDetailsControl";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { Spinner } from "../components/ui/spinner";
import { formatInkError, inkAnswerError, inkJsonRequest } from "./inkApi";
import { asRequirementsScene, requirementsSceneMatchesState } from "./inkEvidence.logic";
import { sameMotionSpan, type InkMotionSpan, type MotionCheck } from "./inkMotion.logic";
import { isRecord } from "./inkUtil";
import { checkPart, checkText } from "./inkChecks.logic";
import { useInkViewerStore } from "./viewer/viewerStore";

async function checkMotion(range: InkMotionSpan, stale: string) {
  const store = useInkViewerStore.getState();
  if (store.motionCheck?.status === "running" || store.openingModelPath) return;
  const run = { status: "running" } as const;
  useInkViewerStore.setState({ motionCheck: run });
  const finish = (motionCheck: MotionCheck) => {
    if (useInkViewerStore.getState().motionCheck === run)
      useInkViewerStore.setState({ motionCheck });
  };
  try {
    const answer = await inkJsonRequest("/api/ink/checks/motion", {}, store.activeTarget, {
      timeoutMs: 240_000,
    });
    const report = answer.body?.report;
    if (
      !answer.ok ||
      !isRecord(report) ||
      !Array.isArray(report.span) ||
      report.span.length !== 2 ||
      typeof report.poses !== "number" ||
      report.poses < 2 ||
      !Number.isSafeInteger(report.poses) ||
      (report.status !== "certified" &&
        report.status !== "clash" &&
        report.status !== "unverified" &&
        report.status !== "sampled" &&
        report.status !== "failed" &&
        report.status !== "uncertified")
    ) {
      finish({ status: "error", message: answer.status === 409 ? stale : inkAnswerError(answer) });
      return;
    }
    const latest = useInkViewerStore.getState();
    if (
      !requirementsSceneMatchesState(
        asRequirementsScene(answer.body?.scene),
        latest.engineState,
        latest.openingModelPath,
      ) ||
      !sameMotionSpan([report.span[0], report.span[1]], range)
    ) {
      finish({ status: "error", message: stale });
      return;
    }
    finish({
      status: report.status,
      poses: report.poses,
      pair:
        Array.isArray(report.pair) &&
        report.pair.length === 2 &&
        report.pair.every((p) => typeof p === "string")
          ? report.pair.map(checkPart).join(" ↔ ")
          : null,
      time: typeof report.time === "number" && Number.isFinite(report.time) ? report.time : null,
    });
  } catch (error) {
    finish({ status: "error", message: formatInkError(error) });
  }
}

export function InkMotionCheck({ range }: { readonly range: InkMotionSpan }) {
  const gt = useGT();
  const check = useInkViewerStore((state) => state.motionCheck);
  const busy = check?.status === "running";
  const result = check && "poses" in check ? check : null;
  return (
    <div className="min-w-0 text-xs text-muted-foreground">
      <SharedTooltipTrigger
        label={gt`3D Verify checks one pose. Check motion for clashes along the full path.`}
        side="left"
        render={
          <ThreadDetailsControl
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void checkMotion(range, gt`The model changed. Check motion again.`)}
          />
        }
      >
        {busy ? <Spinner tone="muted" /> : <MoveIcon className="size-3.5" />}
        {busy ? gt`Checking motion…` : gt`Check motion`}
      </SharedTooltipTrigger>
      <div role="status" className="mx-2.5 break-words">
        {check?.status === "error" ? (
          checkText(check.message) || gt`Motion inconclusive`
        ) : result ? (
          <>
            <span className={result.status === "clash" ? "text-destructive" : "text-foreground"}>
              {result.status === "clash"
                ? gt`Motion clash`
                : result.status === "certified"
                  ? gt`No clashes across motion`
                  : result.status === "sampled"
                    ? gt`Only sampled poses checked`
                    : result.status === "failed"
                      ? gt`Motion check failed`
                      : gt`Motion inconclusive`}
            </span>
            {" · "}
            {gt`Poses checked · ${{ count: result.poses }}`}
            {result.status !== "certified" && result.pair ? (
              <p>
                {result.pair}
                {result.time !== null ? ` · ≈ ${Number(result.time.toPrecision(4))} s` : null}
              </p>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
