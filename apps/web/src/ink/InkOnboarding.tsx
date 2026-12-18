import { useRef, useState, type ReactNode } from "react";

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
  useMascotReactions(stage, reduced || leaving !== null);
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
