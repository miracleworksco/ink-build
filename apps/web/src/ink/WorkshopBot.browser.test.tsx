import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../test/render";
import { getRenderedAppearance } from "../hooks/useTheme";
import {
  BotAvatar,
  PRIMARY_BOT_LOOK,
  describeBotLook,
  legacyBotLook,
  resolveBotLook,
  workshopBotForLook,
  workshopLook,
} from "./botAvatars";
import { WORKSHOP_MARKS } from "./workshopMarks";
import { drawWorkshopBot, workshopBotPalette, type WorkshopBotCharacter } from "./workshopBotArt";
import { WORKSHOP_BOT_GESTURE_MS, WORKSHOP_BOT_SIZE, WorkshopBot } from "./WorkshopBot";

const WORKSHOP_PENS = {
  Pivot: { light: "#d94a20", dark: "#ff8f64" },
  Pulse: { light: "#087a60", dark: "#62dcba" },
  Patch: { light: "#4357db", dark: "#a6adff" },
  Hoist: { light: "#aa5711", dark: "#ffbe68" },
  Pinch: { light: "#9a3c70", dark: "#f592bf" },
  Scribe: { light: "#2466ac", dark: "#79bfff" },
};

const WORKSHOP_BOT_ACCENTS: Record<WorkshopBotCharacter, { light: string; dark: string }> = {
  ...WORKSHOP_PENS,
  Nib: WORKSHOP_PENS.Pivot,
  Rover: WORKSHOP_PENS.Scribe,
  Loupe: WORKSHOP_PENS.Pinch,
  Zip: WORKSHOP_PENS.Hoist,
  Spool: WORKSHOP_PENS.Patch,
  Vane: WORKSHOP_PENS.Pulse,
  Bit: WORKSHOP_PENS.Scribe,
  Hug: WORKSHOP_PENS.Pinch,
  Chip: WORKSHOP_PENS.Hoist,
  Snip: WORKSHOP_PENS.Pulse,
  Tick: WORKSHOP_PENS.Patch,
  Tap: WORKSHOP_PENS.Pivot,
};

function pixelsOf(canvas: HTMLCanvasElement) {
  return canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
}

/** The renderer's frame, round-tripped through a canvas the way the component shows it. */
function expected(accent: string, gesture: number, pixels: number) {
  const dark = getRenderedAppearance() === "dark";
  const image = drawWorkshopBot({
    character: "Pulse",
    accent,
    side: "right",
    dark,
    gesture,
    pixels,
  });
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = pixels;
  canvas.getContext("2d")!.putImageData(new ImageData(image.data, pixels, pixels), 0, 0);
  return pixelsOf(canvas);
}

it("replaces retired looks by role without losing tint or overriding saved Workshop choices", () => {
  const specialist = resolveBotLook("abc", false, undefined);
  expect(workshopBotForLook(specialist).character).not.toBe("Nib");
  const retired = Array.from({ length: 13 }, (_, shape) => ({ shape, color: 7 }));
  for (const [index, color] of [3, 11, 1, 7, 9, 8, 4].entries()) {
    const preset = legacyBotLook(index);
    expect(preset.color).toBe(color);
    retired.push(preset);
  }
  for (const saved of retired) {
    expect(resolveBotLook("abc", true, saved)).toEqual({ ...PRIMARY_BOT_LOOK, color: saved.color });
    expect(resolveBotLook("abc", false, saved)).toEqual({ ...specialist, color: saved.color });
  }
  for (const [index, mark] of WORKSHOP_MARKS.entries()) {
    const saved = { ...workshopLook(index), color: 11 };
    for (const primary of [true, false]) {
      const look = resolveBotLook("abc", primary, saved);
      expect(look).toEqual(saved);
      expect(workshopBotForLook(look).character).toBe(mark.name);
    }
  }
});

it("matches the 3D pointer pens and monochrome in both themes", () => {
  for (const [i, mark] of WORKSHOP_MARKS.entries()) {
    const { shape } = workshopLook(i);
    const bot = workshopBotForLook({ shape, color: mark.color })!;
    expect(bot.character).toBe(mark.name);
    const pens = WORKSHOP_BOT_ACCENTS[mark.name];
    for (const dark of [true, false]) {
      expect(workshopBotPalette(bot.accent, dark).accent).toEqual(
        (dark ? pens.dark : pens.light)
          .slice(1)
          .match(/../g)!
          .map((channel) => Number.parseInt(channel, 16)),
      );
      const mono = workshopBotPalette(workshopBotForLook({ shape, color: 0 })!.accent, dark);
      expect(mono.accent).toEqual(mono.ink);
    }
  }
});

it("makes one gesture, rests on its last pose, and redraws a new accent without moving again", async () => {
  using _density = vi.spyOn(window, "devicePixelRatio", "get").mockReturnValue(3);
  using _timers = fakeTimers();
  using frames = vi.spyOn(window, "requestAnimationFrame");
  await using screen = await render(
    <WorkshopBot
      character="Pulse"
      accent="light-dark(#087a60, #62dcba)"
      side="right"
      leader={32}
      reducedMotion={false}
    />,
  );
  const canvas = screen.container.querySelector("canvas")!;
  expect(canvas.getBoundingClientRect()).toMatchObject({
    width: WORKSHOP_BOT_SIZE,
    height: WORKSHOP_BOT_SIZE,
  });
  const pixels = canvas.width;
  expect(pixels).toBe(WORKSHOP_BOT_SIZE * 2);
  expect(pixelsOf(canvas)).toEqual(expected("light-dark(#087a60, #62dcba)", 0, pixels));

  const line = screen.container.querySelector("line")!;
  const start = line.getAttribute("x1");
  await act(() => vi.advanceTimersByTime(WORKSHOP_BOT_GESTURE_MS + 50));
  const rest = drawWorkshopBot({
    character: "Pulse",
    accent: "#087a60",
    side: "right",
    gesture: 1,
    dark: false,
    pixels,
  });
  expect(line.getAttribute("x1")).not.toBe(start);
  expect(Number(line.getAttribute("x1"))).toBeCloseTo((rest.tip[0] * WORKSHOP_BOT_SIZE) / pixels);
  expect(Number(line.getAttribute("y1"))).toBeCloseTo((rest.tip[1] * WORKSHOP_BOT_SIZE) / pixels);
  expect(line.getAttribute("x2")).toBe("-32");
  expect(pixelsOf(canvas)).toEqual(expected("light-dark(#087a60, #62dcba)", 1, pixels));
  // At rest it asks for no more frames.
  const moving = frames.mock.calls.length;
  expect(moving).toBeGreaterThan(10);
  await act(() => vi.advanceTimersByTime(WORKSHOP_BOT_GESTURE_MS));
  expect(frames).toHaveBeenCalledTimes(moving);

  await screen.rerender(
    <WorkshopBot
      leader={32}
      character="Pulse"
      accent="#2466ac"
      side="right"
      reducedMotion={false}
    />,
  );
  expect(pixelsOf(canvas)).toEqual(expected("#2466ac", 1, pixels));
  await act(() => vi.advanceTimersByTime(WORKSHOP_BOT_GESTURE_MS));
  expect(frames).toHaveBeenCalledTimes(moving);
});

it("draws the resting pose at once and schedules nothing under reduced motion", async () => {
  using frames = vi.spyOn(window, "requestAnimationFrame");
  await using screen = await render(
    <WorkshopBot leader={32} character="Pulse" accent="#087a60" side="right" reducedMotion />,
  );
  const canvas = screen.container.querySelector("canvas")!;
  expect(pixelsOf(canvas)).toEqual(expected("#087a60", 1, canvas.width));
  expect(frames).not.toHaveBeenCalled();
});

it("keeps porcelain faces legible as the outline changes from black to the chosen accent", async () => {
  await using screen = await render(
    <>
      {(["light", "dark"] as const).map((colorScheme) => (
        <div key={colorScheme} style={{ colorScheme }}>
          <BotAvatar look={PRIMARY_BOT_LOOK} />
        </div>
      ))}
    </>,
  );
  const portraits = screen.container.querySelectorAll("[data-workshop]");
  const fills = new Set<string>();
  for (const [i, portrait] of portraits.entries()) {
    const face = portrait.querySelector("[data-face]")!;
    const { fill, stroke } = getComputedStyle(face);
    expect(stroke).toBe(i === 0 ? "rgb(37, 37, 37)" : "rgb(206, 88, 38)");
    expect(getComputedStyle(portrait.querySelector("[data-eyes]")!).fill).toBe("rgb(37, 37, 37)");
    expect(fill).toContain(portrait.querySelector("linearGradient")!.id);
    expect(portrait.getAttribute("data-workshop")).toBe("Nib");
    const hands = portrait.querySelectorAll("[data-hand]");
    expect(hands).toHaveLength(2);
    for (const hand of hands) {
      expect(getComputedStyle(hand).fill).toBe(fill);
      expect(getComputedStyle(hand).stroke).toBe(stroke);
    }
    fills.add(fill);
  }
  expect(fills.size).toBe(2);
});

it("names each look by its workshop character and color, as the customizer shows it", () => {
  const gt = ((strings: TemplateStringsArray, ...values: unknown[]) =>
    String.raw({ raw: strings }, ...values)) as unknown as Parameters<typeof describeBotLook>[1];
  expect(describeBotLook(PRIMARY_BOT_LOOK, gt)).toEqual({ character: "Nib", color: "Orange" });
  WORKSHOP_MARKS.forEach((mark, index) => {
    expect(describeBotLook(workshopLook(index), gt).character).toBe(mark.name);
  });
  // Retired shapes draw as Nib, and colors wrap like the stored indices always have.
  expect(describeBotLook({ shape: 0, color: 12 }, gt)).toEqual({ character: "Nib", color: "Ink" });
});
