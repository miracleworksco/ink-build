import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { thumbnailKey, useThumbnailStore } from "./inkHomeThumbnailStore";
import { Route as HomeRoute } from "../routes/_chat.index";
import { useModelThumbnail, type ModelThumbnail } from "./inkHomeThumbnails";

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
);
const MODEL = "/p/robot/main.ink";

/** Seeds the store a previous launch left behind. */
async function seedStoredRender(version: number, etag: string) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("ink-build:home-thumbnails", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("renders");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const transaction = db.transaction("renders", "readwrite");
  const record = { blob: new Blob([PNG], { type: "image/png" }), version, etag, savedAt: 1 };
  transaction.objectStore("renders").put({ ...record, format: 2 }, `\0${MODEL}`);
  transaction.objectStore("renders").put(record, `\0${MODEL}.legacy`);
  await new Promise<void>((resolve) => (transaction.oncomplete = () => resolve()));
  db.close();
}

it("paints the stored render on the first frame, then refreshes without ever going blank", async () => {
  await seedStoredRender(1, '"old"');
  // Startup renders nothing until Home's route has loaded, so its gate must leave the cache in memory.
  await HomeRoute.options.beforeLoad?.({} as never);
  // A render saved before project catalogs took precedence still paints, but needs confirmation.
  expect(useThumbnailStore.getState().entries[`\0${MODEL}.legacy`]).toMatchObject({
    current: false,
    url: expect.stringMatching(/^blob:/),
  });

  let freshAnswers = 0;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const version = new URL(url, "http://x").searchParams.get("v");
    if (version === "2") return new Response(null, { status: 304 });
    if (version === "3" && freshAnswers++ === 0) {
      return new Response(PNG, { status: 200, headers: { "x-ink-thumbnail-stale": "1" } });
    }
    expect(new Headers(init?.headers).get("If-None-Match")).toBe('"old"');
    return new Response(PNG, { status: 200, headers: { etag: '"new"' } });
  });
  using _fetch = stubGlobal("fetch", fetchMock);

  const seen: ModelThumbnail[] = [];
  function Probe({ version }: { readonly version: number }) {
    const thumbnail = useModelThumbnail(MODEL, version);
    seen.push(thumbnail);
    return <output>{thumbnail.state === "ready" ? thumbnail.url : thumbnail.state}</output>;
  }

  await using screen = await render(<Probe version={1} />);
  expect(seen[0]?.state).toBe("ready");
  const stored = seen[0]?.state === "ready" ? seen[0].url : "";
  expect(fetchMock).not.toHaveBeenCalled();

  // A `git pull` bumps the project's file times: one cheap 304, same picture.
  await screen.rerender(<Probe version={2} />);
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  await expect.element(screen.getByText(stored)).toBeInTheDocument();

  // An edit: the server answers with the last render while it re-renders, then the new one.
  await screen.rerender(<Probe version={3} />);
  await vi.waitFor(() => expect(screen.getByRole("status").element().textContent).not.toBe(stored));
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(seen.every((thumbnail) => thumbnail.state === "ready")).toBe(true);
});

it("polls through a cold render and keeps only the finished picture", async () => {
  const cold = "/p/robot/cold.ink";
  let polls = 0;
  using _fetch = stubGlobal(
    "fetch",
    vi.fn(async () =>
      polls++ === 0
        ? new Response(null, { status: 202 })
        : new Response(PNG, { status: 200, headers: { etag: '"cold"' } }),
    ),
  );
  function Probe() {
    const thumbnail = useModelThumbnail(cold, 7);
    return <output>{thumbnail.state}</output>;
  }

  await using screen = await render(<Probe />);
  await expect.element(screen.getByText("loading")).toBeInTheDocument();
  await expect.element(screen.getByText("ready")).toBeInTheDocument();
  expect(polls).toBe(2);
});

it("keeps a slow card alive while mounted and stops polling when it leaves", async () => {
  using _timers = fakeTimers();
  const pending = vi.fn(async () => new Response(null, { status: 202 }));
  using _fetch = stubGlobal("fetch", pending);
  function Probe() {
    return <output>{useModelThumbnail("/p/slow.ink", 1).state}</output>;
  }
  await using screen = await render(<Probe />);
  await act(() => vi.advanceTimersByTimeAsync(330_000));
  const count = pending.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(pending.mock.calls.length).toBeGreaterThan(count);
  await screen.rerender(<div />);
  const after = pending.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(pending).toHaveBeenCalledTimes(after);
});

it("paints a server stale thumbnail immediately on a cold browser, sends its ETag on polls, and swaps cleanly when fresh", async () => {
  const edited = "/p/robot/edited-cold.ink";
  let polls = 0;
  const seenIfNoneMatch: Array<string | null> = [];
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    seenIfNoneMatch.push(new Headers(init?.headers).get("If-None-Match"));
    polls += 1;
    if (polls === 1) {
      return new Response(PNG, {
        status: 200,
        headers: { etag: '"stale-v1"', "x-ink-thumbnail-stale": "1" },
      });
    }
    if (polls === 2) {
      return new Response(null, { status: 202 });
    }
    return new Response(PNG, { status: 200, headers: { etag: '"fresh-v2"' } });
  });
  using _fetch = stubGlobal("fetch", fetchMock);

  const states: string[] = [];
  function Probe() {
    const thumbnail = useModelThumbnail(edited, 10, undefined, "high");
    states.push(thumbnail.state);
    return <output>{thumbnail.state === "ready" ? thumbnail.url : thumbnail.state}</output>;
  }

  await using screen = await render(<Probe />);
  await vi.waitFor(() => expect(polls).toBe(1));
  await vi.waitFor(() =>
    expect(screen.getByRole("status").element().textContent).toMatch(/^blob:/),
  );
  const staleUrl = screen.getByRole("status").element().textContent!;

  await vi.waitFor(() => expect(polls).toBe(3));
  await vi.waitFor(() =>
    expect(screen.getByRole("status").element().textContent).not.toBe(staleUrl),
  );
  expect(seenIfNoneMatch).toEqual([null, '"stale-v1"', '"stale-v1"']);
  // Once the stale render arrived, the card stayed ready through the 202 poll and fresh swap.
  const firstReadyIndex = states.indexOf("ready");
  expect(firstReadyIndex).toBeGreaterThanOrEqual(0);
  expect(states.slice(firstReadyIndex).every((state) => state === "ready")).toBe(true);
});

it("retries immediately when the model version changes after a prior render failure", async () => {
  const broken = "/p/robot/broken.ink";
  const fetchMock = vi.fn(async (url: string) => {
    const version = new URL(url, "http://x").searchParams.get("v");
    if (version === "1") return new Response(null, { status: 404 });
    return new Response(PNG, { status: 200, headers: { etag: '"fixed"' } });
  });
  using _fetch = stubGlobal("fetch", fetchMock);

  function Probe({ version }: { readonly version: number }) {
    const thumbnail = useModelThumbnail(broken, version);
    return <output>{thumbnail.state}</output>;
  }

  await using screen = await render(<Probe version={1} />);
  await expect.element(screen.getByText("failed")).toBeInTheDocument();

  await screen.rerender(<Probe version={2} />);
  await expect.element(screen.getByText("ready")).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("shows the last render after a failed edit without saving it as current", async () => {
  const file = "/p/robot/last-good.ink";
  const fetchMock = vi.fn(
    async () =>
      new Response(PNG, {
        headers: { "x-ink-thumbnail-stale": "paused", etag: '"previous"' },
      }),
  );
  using _fetch = stubGlobal("fetch", fetchMock);
  function Probe() {
    const thumbnail = useModelThumbnail(file, 3);
    return <output>{thumbnail.state}</output>;
  }
  await using screen = await render(<Probe />);
  await expect.element(screen.getByText("ready")).toBeInTheDocument();
  expect(useThumbnailStore.getState().entries[thumbnailKey(null, file)]?.current).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([200, 404])(
  "retries a remounted card once after the original cooldown (reply %i)",
  async (status) => {
    const file = `/p/retry-${status}.ink`;
    let requests = 0;
    using _fetch = stubGlobal("fetch", async () => {
      requests++;
      return requests === 2 && status === 200
        ? new Response(PNG)
        : new Response(null, { status: 404 });
    });
    function Probe() {
      return <output>{useModelThumbnail(file, 1).state}</output>;
    }
    await using screen = await render(<Probe />);
    await expect.element(screen.getByText("failed")).toBeInTheDocument();
    await screen.rerender(<div />);
    const failed = useThumbnailStore.getState().failures[thumbnailKey(null, file)]!;
    {
      using _timers = fakeTimers();
      vi.setSystemTime(failed.at + 15_000);
      await screen.rerender(<Probe />);
      await act(() => vi.advanceTimersByTimeAsync(44_999));
      expect(requests).toBe(1);
      await act(() => vi.advanceTimersByTimeAsync(60_001));
      expect(requests).toBe(2);
    }
    await expect.element(screen.getByText(status === 200 ? "ready" : "failed")).toBeInTheDocument();
  },
);
