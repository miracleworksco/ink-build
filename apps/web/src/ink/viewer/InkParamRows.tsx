import { useGT } from "gt-react";
import { RefreshCwIcon, ZapIcon } from "lucide-react";
import { useRef } from "react";

import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { cn } from "../../lib/utils";
import { jointDetents, jointProgress, snapJointDragValue } from "./inkJoints.logic";
import {
  formatParamValue,
  isParamModified,
  paramReadoutMinCh,
  paramSweeps,
  paramValueOf,
  type InkParamDescriptor,
} from "./inkParams.logic";
import {
  JointResetButton,
  rangeStyle,
  sliderClassName,
  tickStyle,
  useSliderInput,
} from "./InkJointRows";
import { useInkViewerStore } from "./viewerStore";

/** The rows of the controls drawer's Dimensions group: one per geometry parameter. */
export function ParamRows({ params }: { readonly params: readonly InkParamDescriptor[] }) {
  return params.map((param) => <ParamRow key={param.name} param={param} />);
}

/**
 * One geometry parameter: a slider in its own unit (or a segmented control over its cases), its
 * readout, how it previews, and a reset once it leaves the file's value.
 */
function ParamRow({ param }: { readonly param: InkParamDescriptor }) {
  const gt = useGT();
  const value = useInkViewerStore((state) => paramValueOf(param, state.paramValues));
  const sweeps = useInkViewerStore(
    (state) =>
      paramSweeps(param, state.engineState?.liveParams) && !state.paramsRebuildOnly[param.name],
  );
  const resetParam = useInkViewerStore((state) => state.resetParam);
  const refused = useInkViewerStore((state) => state.paramsRefused[param.name] ?? null);
  const rowRef = useRef<HTMLDivElement>(null);
  const modified = isParamModified(param, value);
  const readout = formatParamValue(param, value);
  const label = param.label;
  const why = param.why;
  const how = sweeps
    ? gt`Previews live as you drag`
    : why
      ? gt`Rebuilds the model at each value (${{ why }})`
      : gt`Rebuilds the model at each value`;
  const reset = () => resetParam(param.name);

  return (
    <div
      ref={rowRef}
      data-ink-param={param.name}
      data-ink-param-live={sweeps ? "sweep" : "rebuild"}
      data-modified={modified ? "true" : "false"}
    >
      <div className="flex flex-wrap items-center gap-x-1.5">
        <span className="flex min-w-0 grow items-center gap-1 text-xs wrap-break-word text-foreground">
          <SharedTooltipTrigger
            render={<span data-ink-param-how="" className="flex shrink-0 text-muted-foreground" />}
            label={how}
            side="left"
          >
            {sweeps ? (
              <ZapIcon aria-hidden="true" className="size-3" />
            ) : (
              <RefreshCwIcon aria-hidden="true" className="size-3" />
            )}
          </SharedTooltipTrigger>
          <span className="min-w-0">{label}</span>
        </span>
        <div className="ms-auto flex items-center gap-1.5">
          <span
            data-ink-param-readout=""
            className={cn(
              "shrink-0 text-right text-2xs tabular-nums select-none",
              modified ? "font-medium text-foreground" : "text-foreground/75",
            )}
            style={{ minWidth: `${paramReadoutMinCh(param)}ch` }}
            onDoubleClick={reset}
          >
            {readout}
          </span>
          <JointResetButton
            visible={modified}
            label={gt`Reset ${{ label }}`}
            onReset={() => {
              // The button hides once the value is the file's again, so focus moves to its control.
              rowRef.current
                ?.querySelector<HTMLElement>("[data-ink-param-slider], [data-slot='toggle']")
                ?.focus();
              reset();
            }}
          />
        </div>
      </div>
      {param.cases ? (
        <ParamCases param={param} value={value} how={how} />
      ) : (
        <ParamSlider param={param} value={value} readout={readout} how={how} onReset={reset} />
      )}
      {refused ? (
        <p
          role="status"
          data-ink-param-refused=""
          className="text-2xs wrap-anywhere text-muted-foreground"
        >
          {gt`Not applied: ${{ reason: refused }}`}
        </p>
      ) : null}
    </div>
  );
}

function ParamSlider({
  param,
  value,
  readout,
  how,
  onReset,
}: {
  readonly param: InkParamDescriptor;
  readonly value: number;
  readonly readout: string;
  readonly how: string;
  readonly onReset: () => void;
}) {
  const setParamValue = useInkViewerStore((state) => state.setParamValue);
  const [min, max] = param.limits;
  const drag = useSliderInput((next) => setParamValue(param.name, next), {
    grab: () => useInkViewerStore.getState().beginParamDrag(param.name),
    release: (gesture) => useInkViewerStore.getState().endParamDrag(gesture),
    cancel: (gesture) => useInkViewerStore.getState().cancelParamDrag(gesture),
  });
  const detents = jointDetents(param.defaultValue, min, max);
  const home = jointProgress(param.defaultValue, min, max);
  return (
    <div className="relative flex h-6 items-center">
      {home > 0 && home < 1 ? (
        <span
          aria-hidden="true"
          className="ink-joint-home-tick bg-foreground/75!"
          style={tickStyle(home)}
        />
      ) : null}
      <input
        type="range"
        data-ink-param-slider=""
        aria-label={param.label}
        aria-valuetext={readout}
        aria-description={how}
        className={sliderClassName}
        min={min}
        max={max}
        step={param.step}
        value={value}
        style={rangeStyle(value, min, max, false)}
        onPointerDown={(event) => {
          if (event.button === 0) drag.onPointerDown(event);
        }}
        onKeyDown={drag.onKeyDown}
        onChange={(event) => {
          const next = event.currentTarget.valueAsNumber;
          setParamValue(
            param.name,
            drag.draggingRef.current ? snapJointDragValue(next, min, max, detents) : next,
          );
        }}
        onDoubleClick={onReset}
      />
    </div>
  );
}

/** A parameter written with `(cases ...)` picks one of them; each pick builds at once. */
function ParamCases({
  param,
  value,
  how,
}: {
  readonly param: InkParamDescriptor;
  readonly value: number;
  readonly how: string;
}) {
  const commitParamValue = useInkViewerStore((state) => state.commitParamValue);
  const cases = param.cases ?? [];
  return (
    <ToggleGroup
      aria-label={param.label}
      aria-description={how}
      variant="segmented"
      className="my-1 max-w-full flex-wrap"
      value={[String(value)]}
      onValueChange={(next) => {
        const picked = Number(next[0]);
        if (next.length > 0 && Number.isFinite(picked)) commitParamValue(param.name, picked);
      }}
    >
      {cases.map((option) => (
        <Toggle key={option} value={String(option)} data-ink-param-case={option}>
          <span className="text-2xs tabular-nums">{formatParamValue(param, option)}</span>
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
