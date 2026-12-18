import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../test/render";
import { readPreparedConnection } from "../state/session";
import { INK_PICTURE_RETRY_MS, usePartPicture } from "./InkPartThumbnail";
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
