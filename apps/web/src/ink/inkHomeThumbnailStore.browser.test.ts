import { expect, it, vi } from "vite-plus/test";

import { hydrateInkHomeThumbnails, persist, useThumbnailStore } from "./inkHomeThumbnailStore";

const DATABASE = "ink-build:home-thumbnails";
const PNG = new Blob([Uint8Array.of(0x89, 0x50, 0x4e, 0x47)], { type: "image/png" });
const ENTRY = { url: "", blob: PNG, version: 1, etag: null, current: true };

function opened(request: IDBOpenDBRequest): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("blocked"));
  });
}

/** What another tab would see in the store right now. */
async function storedKeys(): Promise<IDBValidKey[]> {
  const db = await opened(indexedDB.open(DATABASE));
  const transaction = db.transaction("renders");
  const keys = transaction.objectStore("renders").getAllKeys();
  // A successful read can still hold the database open until its transaction completes.
  db.close();
  return new Promise<IDBValidKey[]>((resolve, reject) => {
    transaction.oncomplete = () => resolve(keys.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

/** Hands the store's next open a stand-in request the test settles by hand. */
function interceptNextOpen() {
  const request = Object.assign(new EventTarget(), {
    result: { close: vi.fn() } as unknown as IDBDatabase,
  });
  const open = vi.spyOn(indexedDB, "open").mockImplementationOnce(() => request as never);
  return { request, open };
}

async function resetThumbnailDatabase() {
  await new Promise<void>((resolve, reject) => {
    const removal = indexedDB.deleteDatabase(DATABASE);
    removal.onsuccess = () => resolve();
    removal.onerror = () => reject(removal.error);
  });
  useThumbnailStore.setState({ entries: {}, failures: {} });
}

it("hydrates stored renders on the next load after a blocked startup read", async () => {
  await resetThumbnailDatabase();
  const seed = indexedDB.open(DATABASE, 1);
  seed.onupgradeneeded = () => seed.result.createObjectStore("renders");
  const db = await opened(seed);
  const put = db.transaction("renders", "readwrite");
  put.objectStore("renders").put({ ...ENTRY, url: undefined, savedAt: 1 }, "\0/p/arm.ink");
  await new Promise<void>((resolve) => (put.oncomplete = () => resolve()));
  db.close();

  const { request, open } = interceptNextOpen();
  const first = hydrateInkHomeThumbnails();
  request.dispatchEvent(new Event("blocked"));
  await first;
  open.mockRestore();
  expect(useThumbnailStore.getState().entries["\0/p/arm.ink"]).toBeUndefined();

  await hydrateInkHomeThumbnails();
  await vi.waitFor(() =>
    expect(useThumbnailStore.getState().entries["\0/p/arm.ink"]?.version).toBe(1),
  );
});

it("steps aside for another tab's upgrade and reopens the upgraded store", async () => {
  await resetThumbnailDatabase();
  persist("before", ENTRY);
  await vi.waitFor(async () => expect(await storedKeys()).toContain("before"));

  // A newer build in another tab upgrades the database; this tab's open connection must not block it.
  const upgrade = indexedDB.open(DATABASE, 2);
  upgrade.onupgradeneeded = () => upgrade.result.createObjectStore("newer");
  (await opened(upgrade)).close();

  persist("after", ENTRY);
  await vi.waitFor(async () => expect(await storedKeys()).toContain("after"));
});

it("closes only the abandoned connection when a blocked open succeeds late", async () => {
  // Clearing site data closes the store's connection, so its next write opens afresh.
  await resetThumbnailDatabase();
  const { request, open } = interceptNextOpen();
  persist("while-blocked", ENTRY);
  request.dispatchEvent(new Event("blocked"));

  persist("newer", ENTRY);
  expect(open).toHaveBeenCalledTimes(2);
  open.mockRestore();
  await vi.waitFor(async () => expect(await storedKeys()).toContain("newer"));

  request.dispatchEvent(new Event("success"));
  expect(request.result.close).toHaveBeenCalledTimes(1);

  // The newer connection is still the store's: the next write reuses it without reopening.
  const reopen = vi.spyOn(indexedDB, "open");
  persist("reused", ENTRY);
  expect(reopen).not.toHaveBeenCalled();
  reopen.mockRestore();
  await vi.waitFor(async () => expect(await storedKeys()).toContain("reused"));
});
