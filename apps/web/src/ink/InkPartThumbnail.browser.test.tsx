import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { readPreparedConnection } from "../state/session";
import { INK_PICTURE_RETRY_MS, InkPartThumbnail, usePartPicture } from "./InkPartThumbnail";
import { useInkProcurementStore } from "./useInkProcurement";

vi.mock("../state/session", { spy: true });

const REMOTE = EnvironmentId.make("workshop");

function Probe({ src, label }: { readonly src: string; readonly label: string }) {
  const picture = usePartPicture(src);
  return (
    <button type="button" aria-label={label} onClick={picture.onError}>
      {picture.url ?? "glyph"}
    </button>
  );
}

/** A synchronous click, so a fake clock is not needed to drive the pointer. */
function press(button: { element: () => Element }) {
  button.element().dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

it("wakes every card on a remote Ink render after one cooldown, but keeps a broken vendor photo hidden", async () => {
  vi.mocked(readPreparedConnection).mockReturnValue({
    httpBaseUrl: "http://workshop.tailnet:5743",
  } as PreparedConnection);
  useInkProcurementStore.setState({ target: { environmentId: REMOTE, projectId: null } });
  using _target = { [Symbol.dispose]: () => useInkProcurementStore.setState({ target: null }) };
  const render503 = "/api/ink/part-thumbnail/bracket.png";
  const remoteUrl = `http://workshop.tailnet:5743${render503}`;
  const vendor = "https://cdn.example.com/broken.jpg";

  await using screen = await render(
    <>
      <Probe src={render503} label="list" />
      <Probe src={render503} label="detail" />
      <Probe src={vendor} label="photo" />
    </>,
  );
  const text = (label: string) => screen.getByRole("button", { name: label }).element().textContent;
  expect([text("list"), text("detail"), text("photo")]).toEqual([remoteUrl, remoteUrl, vendor]);

  using _timers = fakeTimers();
  // The engine restarting answers one card's request with a 503; every card showing it waits.
  await act(() => press(screen.getByRole("button", { name: "list" })));
  await act(() => press(screen.getByRole("button", { name: "photo" })));
  expect([text("list"), text("detail"), text("photo")]).toEqual(["glyph", "glyph", "glyph"]);

  await act(() => vi.advanceTimersByTime(INK_PICTURE_RETRY_MS - 1));
  expect([text("list"), text("detail")]).toEqual(["glyph", "glyph"]);
  await act(() => vi.advanceTimersByTime(1));
  expect([text("list"), text("detail"), text("photo")]).toEqual([remoteUrl, remoteUrl, "glyph"]);
  expect(vi.getTimerCount()).toBe(0);
});

it("drops a part's cooldown when it fails again, so only the newest failure's timer stands", async () => {
  const render503 = "/api/ink/part-thumbnail/hinge.png";
  await using screen = await render(<Probe src={render503} label="card" />);
  const card = screen.getByRole("button", { name: "card" });

  using _timers = fakeTimers();
  await act(() => press(card));
  await act(() => vi.advanceTimersByTime(INK_PICTURE_RETRY_MS));
  expect(card.element().textContent).toBe(render503);

  await act(() => press(card));
  expect(vi.getTimerCount()).toBe(1);
  await act(() => vi.advanceTimersByTime(INK_PICTURE_RETRY_MS - 1));
  expect(card.element().textContent).toBe("glyph");
  await act(() => vi.advanceTimersByTime(1));
  expect(card.element().textContent).toBe(render503);
});

it("drops an unfinished Ink render's request when its row goes, but not while it only redraws", async () => {
  const src = "/api/ink/part-thumbnail/yoke.png";
  // Far below the fold, a lazy picture has not started loading, so nothing can finish it here.
  const row = (className: string) => (
    <div style={{ paddingTop: 20_000 }}>
      <InkPartThumbnail kind="print" src={src} className={className} />
    </div>
  );
  await using screen = await render(row("size-12"));
  const image = screen.container.querySelector("img")!;
  await screen.rerender(row("size-9"));
  expect(screen.container.querySelector("img")).toBe(image);
  expect(image.getAttribute("src")).toBe(src);
  await screen.rerender(null);
  expect(image.getAttribute("src")).toBeNull();
});

it("leaves connections free while parts load and stops unfinished pictures during an edit", async () => {
  // Enqueue every row, but keep the lazy images offscreen so we can finish one at a time.
  using _observer = stubGlobal("IntersectionObserver", undefined);
  const parts = ["a", "b", "c", "d"].map((id) => `/api/ink/part-thumbnail?target=${id}`);
  using _reset = {
    [Symbol.dispose]: () => useInkProcurementStore.setState({ partsOutdated: false }),
  };
  const list = (className: string) => (
    <div style={{ paddingTop: 20_000 }}>
      {parts.map((src) => (
        <InkPartThumbnail key={src} inList kind="print" src={src} className={className} />
      ))}
    </div>
  );
  await using screen = await render(list("size-12"));
  const images = () => [...screen.container.querySelectorAll("img")];
  const sources = () => images().map((image) => image.getAttribute("src"));
  expect(sources()).toEqual(parts.slice(0, 2));
  const [first] = images();
  await screen.rerender(list("size-9"));
  expect(images()[0]).toBe(first);
  await act(() => {
    images()[0]!.dispatchEvent(new Event("load"));
  });
  expect(sources()).toEqual(parts.slice(0, 3));
  await act(() => useInkProcurementStore.setState({ partsOutdated: true }));
  expect(sources()).toEqual([parts[0]]);
  await screen.rerender(null);
  await screen.rerender(list("size-12"));
  expect(sources()).toEqual([parts[0]]);
  await act(() => useInkProcurementStore.setState({ partsOutdated: false }));
  expect(sources()).toEqual(parts.slice(0, 3));
});
