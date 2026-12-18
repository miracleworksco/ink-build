import { describe, expect, it } from "vite-plus/test";

import {
  drawWorkshopBot,
  workshopBotPalette,
  WORKSHOP_BOT_SIZE,
  type WorkshopBotCharacter,
  type WorkshopBotSide,
} from "./workshopBotArt";

import { WORKSHOP_MARKS } from "./workshopMarks";

const WORKSHOP_BOT_CHARACTERS = WORKSHOP_MARKS.map((mark) => mark.name);

function workshopBotGestureTip(character: WorkshopBotCharacter, side: WorkshopBotSide) {
  const [x, y] = drawWorkshopBot({
    character,
    side,
    gesture: 1,
    accent: "currentColor",
    dark: false,
    pixels: WORKSHOP_BOT_SIZE,
  }).tip;
  return { x, y };
}

const RETINA = WORKSHOP_BOT_SIZE * 2;

function draw(
  character: WorkshopBotCharacter,
  side: WorkshopBotSide,
  gesture: number,
  dark = false,
) {
  const accent = "light-dark(#087a60, #62dcba)";
  return drawWorkshopBot({ character, accent, side, dark, gesture, pixels: RETINA });
}

const alphaAt = (data: Uint8ClampedArray, x: number, y: number) => data[(y * RETINA + x) * 4 + 3]!;

function relativeLuminance(rgb: readonly number[]) {
  const [r, g, b] = rgb.map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

describe("workshop bots", () => {
  it("keep every frame of every gesture inside the box, facing either way", () => {
    for (const character of WORKSHOP_BOT_CHARACTERS) {
      for (const side of ["left", "right"] as const) {
        for (let step = 0; step <= 10; step++) {
          const { data } = draw(character, side, step / 10);
          let inked = 0;
          let touches = 0;
          for (let y = 0; y < RETINA; y++) {
            for (let x = 0; x < RETINA; x++) {
              if (!alphaAt(data, x, y)) continue;
              inked++;
              if (x === 0 || y === 0 || x === RETINA - 1 || y === RETINA - 1) touches++;
            }
          }
          expect({ character, side, step, touches }).toEqual({ character, side, step, touches: 0 });
          expect(inked / RETINA ** 2, `${character} ${side} ${step}`).toBeGreaterThan(0.1);
        }
      }
    }
  });

  it("end the gesture on the tool, mirrored toward the target, and hold it", () => {
    for (const character of WORKSHOP_BOT_CHARACTERS) {
      const left = workshopBotGestureTip(character, "left");
      const right = workshopBotGestureTip(character, "right");
      expect(left.x + right.x).toBeCloseTo(WORKSHOP_BOT_SIZE, 6);
      expect(right.y).toBeCloseTo(left.y, 6);
      for (const side of ["left", "right"] as const) {
        const tip = workshopBotGestureTip(character, side);
        const rest = draw(character, side, 1);
        expect(rest.tip[0] / 2).toBeCloseTo(tip.x, 6);
        expect(rest.tip[1] / 2).toBeCloseTo(tip.y, 6);
        // The leader starts on ink: some pixel within one CSS pixel of the tip is drawn.
        const [cx, cy] = [Math.round(tip.x * 2), Math.round(tip.y * 2)];
        let near = 0;
        for (let y = cy - 2; y <= cy + 2; y++) {
          for (let x = cx - 2; x <= cx + 2; x++) near = Math.max(near, alphaAt(rest.data, x, y));
        }
        expect(near, `${character} ${side}`).toBeGreaterThan(200);
        expect(draw(character, side, 3).data).toEqual(rest.data);
      }
    }
    // The bots with a pointing tool reach into the third of the box nearest the target.
    for (const character of [
      "Pivot",
      "Pulse",
      "Patch",
      "Nib",
      "Rover",
      "Loupe",
      "Zip",
      "Spool",
      "Vane",
      "Bit",
      "Hug",
      "Chip",
      "Snip",
      "Tick",
      "Tap",
    ] as const) {
      expect(workshopBotGestureTip(character, "left").x).toBeGreaterThan(
        WORKSHOP_BOT_SIZE * (2 / 3),
      );
    }
  });

  it("keeps any accent readable on the stage", () => {
    const darkStage = relativeLuminance([16, 18, 22]);
    const lifted = relativeLuminance(workshopBotPalette("#1a1f5c", true).accent);
    expect((lifted + 0.05) / (darkStage + 0.05)).toBeGreaterThanOrEqual(3);
    const lightStage = relativeLuminance([242, 243, 245]);
    const deepened = relativeLuminance(workshopBotPalette("rgb(250, 240, 120)", false).accent);
    expect((lightStage + 0.05) / (deepened + 0.05)).toBeGreaterThanOrEqual(3);
    // Anything unreadable draws the bot in monochrome, which the study keeps recognizable.
    expect(workshopBotPalette("var(--primary)", false).accent).toEqual(
      workshopBotPalette("#000", false).ink,
    );
  });
});
