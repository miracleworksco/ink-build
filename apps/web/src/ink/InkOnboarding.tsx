import { useEffect, useRef, useState, type ReactNode } from "react";

import { useMediaQuery } from "../hooks/useMediaQuery";
import { INK_UI_FEATURES } from "./features";
import { InkWorkshop, type OnboardingStep as Step } from "./InkWorkshop";
import { useMascotReactions } from "./useMascotReactions";

export function InkOnboarding({ step, ...panels }: { step: Step } & Record<Step, ReactNode>) {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const stage = useRef<HTMLDivElement>(null);
  const [opening, setOpening] = useState(step === "scene" && !reduced);
  const [current, setCurrent] = useState(step);
  const [leaving, setLeaving] = useState<Step | null>(null);
  const [ready, setReady] = useState(false);
  const preparing = opening && !ready && step === "scene";
  // Keep the first pose while fonts settle, then allow a paint before releasing
  // the signature and crew together. A step change cancels a pending opening.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- wait for browser font loading and the first rendered frame
  useEffect(() => {
    if (!preparing) return;
    let cancelled = false;
    let frame = 0;
    const timeout = Promise.withResolvers<void>();
    const timer = window.setTimeout(timeout.resolve, 1000);
    void Promise.race([document.fonts.ready, timeout.promise]).then(() => {
      window.clearTimeout(timer);
      if (cancelled) return;
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setReady(true));
      });
    });
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [preparing]);
  useMascotReactions(stage, reduced || opening || leaving !== null);
  if (opening && (reduced || (leaving && step !== current))) setOpening(false);
  if (step !== current) {
    setCurrent(step);
    setLeaving(reduced ? null : current);
  } else if (reduced && leaving) {
    setLeaving(null);
  }

  return (
    <div
      ref={stage}
      data-ink-preparing={preparing ? "" : undefined}
      data-ink-opening={opening ? "" : undefined}
      data-onboarding-stage=""
      onAnimationEnd={(event) => {
        // Retire the intro once the last visible bot lands. Newly exposed
        // slots after a resize should never wait for the signature again.
        if (!opening || event.animationName !== "ink-arrive") return;
        const arriving = event.currentTarget
          .getAnimations({ subtree: true })
          .some(
            (animation) =>
              animation instanceof CSSAnimation &&
              animation.animationName === "ink-arrive" &&
              animation.playState !== "finished",
          );
        if (!arriving) setOpening(false);
      }}
      className="relative isolate h-dvh min-w-0 flex-1 overflow-hidden bg-background"
    >
      {[leaving, step].map(
        (id) =>
          id && (
            <div
              key={id}
              inert={id !== step}
              className="absolute inset-0 flex"
              data-ink-panel={leaving ? (id === step ? "enter" : "exit") : undefined}
              onAnimationEnd={(event) => {
                if (event.target === event.currentTarget && id !== step) {
                  setLeaving(null);
                  setOpening(false);
                }
              }}
            >
              {panels[id]}
            </div>
          ),
      )}
      {INK_UI_FEATURES.inkBranding && <InkWorkshop layout={step} from={leaving} />}
    </div>
  );
}
