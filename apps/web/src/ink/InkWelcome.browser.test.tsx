import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../test/render";
import { AgentFeedbackOptInView } from "./AgentFeedbackOptIn";
import { InkBuildWordmark } from "./InkLogo";
import { InkOnboarding } from "./InkOnboarding";
import { InkWelcome } from "./InkWelcome";

it("holds the signature and the crew on their first frame until fonts and paint are ready", async () => {
  using _timers = fakeTimers();
  const fonts = Promise.withResolvers<FontFaceSet>();
  using _fonts = vi.spyOn(document.fonts, "ready", "get").mockReturnValue(fonts.promise);
  await using screen = await render(stage("scene"));
  const opening = screen.container.querySelector("[data-ink-opening]")!;
  const animations = opening
    .getAnimations({ subtree: true })
    .filter(
      (animation) =>
        animation instanceof CSSAnimation &&
        ["ink-trace", "ink-arrive"].includes(animation.animationName),
    );
  expect(animations.length).toBeGreaterThan(1);
  await act(() => vi.advanceTimersToNextFrame());
  expect(animations.every((animation) => animation.playState === "paused")).toBe(true);
  await act(async () => fonts.resolve(document.fonts));
  await act(() => vi.advanceTimersToNextFrame());
  expect(opening.hasAttribute("data-ink-preparing")).toBe(true);
  await act(() => vi.advanceTimersToNextFrame());
  expect(animations.every((a) => a.playState === "running")).toBe(true);
});

it("releases the intro after one second even if fonts never finish loading", async () => {
  using _timers = fakeTimers();
  using _fonts = vi.spyOn(document.fonts, "ready", "get").mockReturnValue(new Promise(() => {}));
  await using screen = await render(stage("scene"));
  const opening = screen.container.querySelector("[data-ink-opening]")!;
  await act(() => vi.advanceTimersByTimeAsync(999));
  expect(opening.hasAttribute("data-ink-preparing")).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(1));
  await act(() => vi.advanceTimersToNextFrame());
  await act(() => vi.advanceTimersToNextFrame());
  expect(opening.hasAttribute("data-ink-preparing")).toBe(false);
  expect(
    opening
      .getAnimations({ subtree: true })
      .some(
        (a) =>
          a instanceof CSSAnimation &&
          a.animationName === "ink-arrive" &&
          a.playState === "running",
      ),
  ).toBe(true);
});

it("keeps the welcome artwork and Skip in view down to the minimum desktop window", async () => {
  const { innerWidth, innerHeight } = window;
  await using _restore = {
    [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight),
  };
  const onSkip = vi.fn();
  const onSignIn = vi.fn();
  await using screen = await render(
    <InkOnboarding
      step="scene"
      scene={<InkWelcome busy={false} onSignIn={onSignIn} onSkip={onSkip} />}
      agents={null}
      permissions={null}
    />,
  );
  expect(screen.container.querySelector("[data-agent-feedback-opt-in]")).toBeNull();
  for (const animation of screen.container.getAnimations({ subtree: true })) {
    if (animation.effect?.getTiming().iterations !== Infinity) animation.finish();
  }
  await vi.waitFor(() => expect(screen.container.querySelector("[data-ink-opening]")).toBeNull());
  const skip = screen.getByRole("button", { name: "Skip to agent setup" });
  const create = screen.getByRole("button", { name: "Create account" });
  const signIn = screen.getByRole("button", { name: "Sign in to Ink Account", exact: true });
  const heading = screen.getByRole("heading", { name: "Welcome to Ink Build" });
  for (const [width, height] of [
    [400, 360],
    [1280, 740],
    [1280, 800],
    [1440, 900],
    [1920, 1080],
    [800, 600],
    [960, 700],
    [1024, 513],
    [375, 740],
  ] as const) {
    await page.viewport(width, height);
    const crew = screen.container.querySelector("[data-ink-crew]")!;
    expect(crew).not.toBeNull();
    for (const motion of crew.getAnimations({ subtree: true })) {
      if (motion instanceof CSSAnimation && motion.animationName === "ink-arrive") {
        expect(motion.effect!.getTiming().delay).toBeLessThan(500);
      }
      motion.pause();
      motion.currentTime = 3000;
    }
    const bounds = crew.getBoundingClientRect();
    expect(bounds.width).toBe(width);
    expect(bounds.height).toBe(height);
    const visible = Array.from(heading.element().querySelectorAll("svg")).filter(
      (logo) => logo.getBoundingClientRect().width > 0,
    );
    expect(visible).toHaveLength(1);
    const art = visible[0]!.getBoundingClientRect();
    expect(art.width).toBeLessThanOrEqual(width);
    expect(art.height).toBeGreaterThan(0);
    expect(art.top).toBeGreaterThanOrEqual(0);
    if (width >= 1440) expect(art.width).toBeGreaterThanOrEqual(height * 0.648);
    const controls = skip.element().getBoundingClientRect();
    const primary = create.element().getBoundingClientRect();
    const secondary = signIn.element().getBoundingClientRect();
    expect(primary.bottom).toBeLessThan(secondary.top);
    expect(secondary.bottom).toBeLessThan(controls.top);
    expect(primary.width).toBeGreaterThanOrEqual(260);
    expect(primary.width).toBeLessThanOrEqual(280);
    expect(secondary.width).toBe(primary.width);
    for (const row of [primary, secondary, controls]) {
      expect((row.left + row.right) / 2).toBeCloseTo(width / 2, 0);
    }
    expect(controls.bottom).toBeLessThanOrEqual(height);
    const actors = [...crew.querySelectorAll("svg[data-workshop]")].filter(
      (actor) => actor.getBoundingClientRect().width > 0,
    );
    expect(actors.length).toBeGreaterThanOrEqual(width === 1280 ? 17 : 4);
    for (const actor of actors) {
      const rect = actor.getBoundingClientRect();
      expect
        .soft(
          rect.right <= art.left - 8 ||
            rect.left >= art.right + 8 ||
            rect.bottom <= art.top - 8 ||
            rect.top >= controls.bottom + 8,
          `${actor.parentElement?.dataset.actor} at ${width}x${height} ${[art.left, art.top, art.right, controls.bottom, rect.left, rect.top, rect.right, rect.bottom].map(Math.round)}`,
        )
        .toBe(true);
    }
  }
  await userEvent.click(skip);
  expect(onSkip).toHaveBeenCalledOnce();
  expect(onSignIn).not.toHaveBeenCalled();
  await userEvent.click(create);
  await userEvent.click(signIn);
  expect(onSignIn.mock.calls).toEqual([["sign-up"], ["sign-in"]]);
});

it("keeps the pen tip on the signature through the wave and allows Skip while busy", async () => {
  const onSkip = vi.fn();
  await using screen = await render(
    <InkOnboarding
      step="scene"
      scene={<InkWelcome busy onSignIn={vi.fn()} onSkip={onSkip} />}
      agents={null}
      permissions={null}
    />,
  );
  const line = screen.container.querySelector<SVGPathElement>("[data-ink-signature]")!;
  const nib = screen.container.querySelector<SVGGElement>("[data-signing-nib]")!;

  const animations = screen.container.getAnimations({ subtree: true });
  const penTrack = screen.container.querySelector("[data-pen-track]")!;
  const actions = screen.container.querySelector("[aria-busy]")!;
  const bots = [...screen.container.querySelectorAll("[data-actor] > svg")];
  for (const time of [250, 440, 540, 760, 950, 1080, 1210, 1380, 1610, 1880, 2100, 3000]) {
    for (const animation of animations) {
      animation.pause();
      animation.currentTime = time;
    }
    const eyes = getComputedStyle(nib.querySelector("[data-pen-eyes]")!).transform;
    const smile = getComputedStyle(nib.querySelector("[data-pen-smile]")!).transform;
    if (time < 1380) {
      expect(new DOMMatrix(eyes).f).toBeGreaterThan(2);
      expect(new DOMMatrix(smile).a).toBeLessThan(0.6);
    } else if (time >= 1610) {
      expect(eyes).toBe("none");
      expect(smile).toBe("none");
    }
    const progress = 1 - parseFloat(getComputedStyle(line).strokeDashoffset);
    if (time < 1900) {
      expect(getComputedStyle(actions).visibility).toBe("hidden");
      expect(bots.every((bot) => getComputedStyle(bot).opacity === "0")).toBe(true);
    }
    if (time < 540) {
      expect(getComputedStyle(line).opacity).toBe("0");
      if (time === 250) expect(getComputedStyle(penTrack).opacity).toBe("0");
      else {
        expect(getComputedStyle(penTrack).opacity).toBe("1");
        expect(nib.getBoundingClientRect().left).toBeLessThan(line.getBoundingClientRect().left);
      }
      continue;
    }
    if (time === 950) expect(progress).toBeGreaterThan(0.2);
    if (time >= 1380) expect(progress).toBe(1);
    if (time === 2100) {
      expect(getComputedStyle(actions).visibility).toBe("visible");
      expect(bots.some((bot) => Number(getComputedStyle(bot).opacity) > 0)).toBe(true);
      expect(bots.some((bot) => getComputedStyle(bot).opacity === "0")).toBe(true);
    }
    const end = line
      .getPointAtLength(line.getTotalLength() * progress)
      .matrixTransform(line.getScreenCTM()!);
    const tip = new DOMPoint(70, 119).matrixTransform(nib.getScreenCTM()!);
    expect(Math.hypot(end.x - tip.x, end.y - tip.y)).toBeLessThan(1);
    const box = line.ownerSVGElement!.getBoundingClientRect();
    const pen = nib.getBoundingClientRect();
    expect(pen.top).toBeGreaterThan(box.top);
    expect(pen.right).toBeLessThan(box.right);
  }
  await expect.element(screen.getByRole("button", { name: "Create account" })).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "Skip to agent setup" }));
  expect(onSkip).toHaveBeenCalledOnce();
});

function stage(step: "scene" | "agents" | "permissions", change = vi.fn()) {
  return (
    <InkOnboarding
      step={step}
      scene={<InkWelcome busy={false} onSignIn={vi.fn()} onSkip={vi.fn()} />}
      agents={<InkBuildWordmark className="w-56" />}
      permissions={
        <>
          <InkBuildWordmark className="w-56" />
          <AgentFeedbackOptInView checked={false} onCheckedChange={change} />
        </>
      }
    />
  );
}

it("flies the same crew between steps and exposes feedback only on permissions", async () => {
  const { innerWidth, innerHeight } = window;
  await using _restore = {
    [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight),
  };
  await page.viewport(1280, 800);
  const change = vi.fn();
  await using screen = await render(stage("scene"));
  const actor = () => screen.container.querySelector<HTMLElement>('[data-actor="Pulse"]')!;
  const pulse = actor();
  expect(screen.container.querySelector('[role="switch"]')).toBeNull();
  for (const animation of pulse.getAnimations({ subtree: true })) {
    if (animation.effect?.getTiming().iterations !== Infinity) animation.finish();
  }
  const before = pulse.getBoundingClientRect();
  await screen.rerender(stage("agents", change));
  expect(actor()).toBe(pulse);
  expect(screen.container.querySelector("[data-ink-panel=exit]")?.hasAttribute("inert")).toBe(true);
  const flight = pulse.getAnimations();
  expect(
    flight.some((a) => a instanceof CSSTransition && a.transitionProperty === "translate"),
  ).toBe(true);
  for (const animation of flight) {
    animation.pause();
    animation.currentTime = 190;
  }
  const mid = pulse.getBoundingClientRect();
  for (const animation of flight) animation.finish();
  const after = pulse.getBoundingClientRect();
  expect(mid.y + mid.height / 2).toBeLessThan(
    (before.y + after.y + (before.height + after.height) / 2) / 2,
  );
  expect(after.right).toBeLessThan(256);
  expect(screen.container.querySelector('[role="switch"]')).toBeNull();
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-ink-panel=exit]")).toBeNull(),
  );
  await screen.rerender(stage("permissions", change));
  expect(actor()).toBe(pulse);
  expect(
    pulse
      .getAnimations()
      .some((a) => a instanceof CSSTransition && a.transitionProperty === "translate"),
  ).toBe(true);
  const toggle = screen.getByRole("switch", { name: /Let my agents report/ });
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");
  await userEvent.click(toggle);
  expect(change.mock.calls[0]?.[0]).toBe(true);
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-ink-panel=exit]")).toBeNull(),
  );
  expect(
    pulse
      .getAnimations({ subtree: true })
      .some((a) => a instanceof CSSAnimation && a.animationName === "ink-arrive"),
  ).toBe(false);
  await screen.rerender(stage("agents"));
  expect(actor()).toBe(pulse);
  await screen.rerender(stage("scene"));
  expect(actor()).toBe(pulse);
  expect(
    screen.container.querySelector("[data-ink-panel=enter] [data-ink-welcome]"),
  ).not.toBeNull();
});

it("rests immediately with reduced motion, including on a step change", async () => {
  const session = cdp();
  await session.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await using _restore = {
    [Symbol.asyncDispose]: async () => {
      await session.send("Emulation.setEmulatedMedia", { features: [] });
    },
  };
  await using screen = await render(stage("scene"));
  for (const step of ["scene", "agents", "permissions", "agents", "scene"] as const) {
    await screen.rerender(stage(step));
    const eyes = screen.container.querySelector('[data-actor="Pivot"] [data-eyes]')!;
    using frame = vi.spyOn(window, "requestAnimationFrame");
    pointAt(screen.container, eyes, 100);
    expect(frame).not.toHaveBeenCalled();
    expect(getComputedStyle(eyes).translate).toBe("none");
    expect(getComputedStyle(screen.container.querySelector("[data-pen-smile]")!).transform).toBe(
      "none",
    );
    expect(screen.container.querySelector("[data-ink-panel]")).toBeNull();
    expect(
      screen.container.querySelector("[data-ink-crew]")!.getAnimations({ subtree: true }),
    ).toHaveLength(0);
    expect(
      screen.container
        .querySelector<SVGPathElement>("[data-ink-signature]")
        ?.ownerSVGElement?.getAnimations({ subtree: true }) ?? [],
    ).toHaveLength(0);
  }
});

it.each(["agents", "permissions"] as const)(
  "keeps %s mascots in the margins and clears them when the form needs the width",
  async (step) => {
    const { innerWidth, innerHeight } = window;
    await using _restore = {
      [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight),
    };
    await using screen = await render(stage(step));
    for (const [width, height, count] of [
      [1280, 800, 6],
      [1024, 513, 6],
      [960, 700, 6],
      [800, 600, 0],
      [400, 360, 0],
      [375, 740, 0],
    ] as const) {
      await page.viewport(width, height);
      const crew = screen.container.querySelector("[data-ink-crew]")!;
      for (const animation of crew.getAnimations({ subtree: true })) {
        animation.pause();
        animation.currentTime = 2400;
      }
      const visible = [...crew.querySelectorAll("[data-workshop]")].filter((bot) =>
        bot.checkVisibility({ visibilityProperty: true }),
      );
      expect(visible).toHaveLength(count && step === "permissions" ? 4 : count);
      // Both forms reserve 1.5rem of padding on each side.
      const margin = (width - (step === "agents" ? 768 : 576)) / 2 + 24;
      for (const bot of visible) {
        pointAt(screen.container, bot, 0, "pointerdown");
        expect(bot.getAnimations().some((a) => a.id === "ink-hop")).toBe(false);
        const bounds = bot.getBoundingClientRect();
        expect(
          bounds.right <= margin || bounds.left >= width - margin,
          bot.getAttribute("data-workshop") ?? "",
        ).toBe(true);
      }
    }
  },
);

function pointAt(root: HTMLElement, target: Element, offset = 0, type = "pointermove") {
  const bounds = target.getBoundingClientRect();
  root.querySelector("[data-onboarding-stage]")!.dispatchEvent(
    new PointerEvent(type, {
      clientX: bounds.left + bounds.width / 2 + offset,
      clientY: bounds.top + bounds.height / 2,
      bubbles: true,
    }),
  );
}

it("tracks the pointer with just the eyes, resets on leave and keeps controls clickable", async () => {
  const { innerWidth, innerHeight } = window;
  await using _restore = { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
  await page.viewport(1280, 800);
  const skip = vi.fn();
  const view = (step: "scene" | "agents" | "permissions") => (
    <InkOnboarding
      step={step}
      scene={<InkWelcome busy={false} onSignIn={vi.fn()} onSkip={skip} />}
      agents={<button onClick={skip}>Continue</button>}
      permissions={
        <>
          <InkBuildWordmark className="w-56" />
          <AgentFeedbackOptInView checked={false} onCheckedChange={skip} />
        </>
      }
    />
  );
  await using screen = await render(view("scene"));
  for (const step of ["scene", "agents", "permissions"] as const) {
    await screen.rerender(view(step));
    for (const a of screen.container.getAnimations({ subtree: true })) {
      if (a.effect?.getTiming().iterations !== Infinity) a.finish();
    }
    await vi.waitFor(() => expect(screen.container.querySelector("[data-ink-panel]")).toBeNull());
    if (step === "scene") {
      await vi.waitFor(() =>
        expect(screen.container.querySelector("[data-ink-opening]")).toBeNull(),
      );
      const pen = screen.container.querySelector<SVGGElement>("[data-pen-eyes]")!;
      expect(getComputedStyle(pen).animationName).toBe("workshop-blink");
      for (const direction of [1, -1]) {
        pointAt(screen.container, pen, direction * 150);
        await vi.waitFor(() =>
          expect(direction * parseFloat(getComputedStyle(pen).translate)).toBeGreaterThan(2),
        );
      }
      screen.container
        .querySelector("[data-onboarding-stage]")!
        .dispatchEvent(new PointerEvent("pointerleave"));
      await vi.waitFor(() => expect(getComputedStyle(pen).translate).toBe("none"));
    }
    const art = screen.container.querySelector<SVGElement>('[data-actor="Pulse"] > svg')!;
    const eyes = art.querySelector<SVGGElement>("[data-eyes]")!;
    expect(getComputedStyle(eyes).translate).toBe("none");
    for (const direction of [1, -1]) {
      pointAt(screen.container, eyes, direction * 100);
      await vi.waitFor(() => {
        const [x, y = 0] = getComputedStyle(eyes).translate.split(" ").map(parseFloat);
        expect(direction * x!).toBeGreaterThan(2.5);
        expect(Math.abs(x!)).toBeLessThanOrEqual(3);
        expect(Math.abs(y)).toBeLessThanOrEqual(2);
      });
    }
    const beforeHover = eyes.style.translate;
    pointAt(screen.container, art);
    await vi.waitFor(() => expect(eyes.style.translate).not.toBe(beforeHover));
    pointAt(screen.container, art, 0, "pointerdown");
    expect(art.getAnimations().some((a) => a.id === "ink-hop")).toBe(false);
    expect(getComputedStyle(art).rotate).toBe("none");
    screen.container
      .querySelector("[data-onboarding-stage]")!
      .dispatchEvent(new PointerEvent("pointerleave"));
    await vi.waitFor(() => expect(getComputedStyle(eyes).translate).toBe("none"));
    await userEvent.click(
      step === "scene"
        ? screen.getByRole("button", { name: "Skip to agent setup" })
        : step === "agents"
          ? screen.getByRole("button")
          : screen.getByRole("switch"),
    );
  }
  expect(skip).toHaveBeenCalledTimes(3);
});

it("explains feedback on hover and keyboard focus without changing the switch", async () => {
  const change = vi.fn();
  await using screen = await render(<AgentFeedbackOptInView checked onCheckedChange={change} />);
  const learn = screen.getByRole("button", { name: "Learn more" });
  const details =
    "When enabled, agents can send anonymous bug reports and feedback to the Ink Build team. Only the bug category and area are sent automatically; any written details wait for your approval first. No account needed, and no files or chat history are ever sent.";
  // The portal stays out of screen readers' browse order. The button describes the text.
  const tip = page.getByText(details);
  await userEvent.hover(learn);
  await expect.element(tip).toBeVisible();
  await expect.element(learn).toHaveAccessibleDescription(details);
  await userEvent.unhover(learn);
  await expect.element(tip).not.toBeInTheDocument();
  screen.container.querySelector<HTMLElement>('[role="switch"]')!.focus();
  await userEvent.tab();
  await expect.element(learn).toHaveFocus();
  await expect.element(tip).toBeVisible();
  await expect.element(learn).toHaveAccessibleDescription(details);
  const popup = tip.element().closest('[role="tooltip"]');
  expect(popup?.id).toBeTruthy();
  expect(learn.element().getAttribute("aria-describedby")).toBe(popup?.id);
  await userEvent.keyboard("{Escape}");
  await expect.element(tip).not.toBeInTheDocument();
  expect(change).not.toHaveBeenCalled();
});
