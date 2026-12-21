/**
 * WCAG contrast ratio of an element's text against what paints behind it: the page, then each
 * ancestor's background down to the element's own, composited in order, so a translucent tint
 * over a popover counts as both. Backdrop blur, images and `opacity` are ignored.
 */
export function textContrast(element: Element): number {
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  const paint = (color: string) => {
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
    return luminance(r!, g!, b!);
  };
  const layers: string[] = [];
  for (let node: Element | null = element; node; node = node.parentElement) {
    layers.unshift(getComputedStyle(node).backgroundColor);
  }
  let background = paint("#fff");
  for (const layer of layers) background = paint(layer);
  const text = paint(getComputedStyle(element).color);
  const [hi, lo] = text > background ? [text, background] : [background, text];
  return (hi + 0.05) / (lo + 0.05);
}

function luminance(r: number, g: number, b: number): number {
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}
