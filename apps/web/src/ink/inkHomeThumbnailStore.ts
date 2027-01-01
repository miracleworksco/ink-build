import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { create } from "zustand";

/**
 * Projects Home thumbnails, kept in IndexedDB across launches so reopening Ink Build paints
 * every card's last picture on its first frame, then quietly checks for a newer one.
 */

const DATABASE_NAME = "ink-build:home-thumbnails";
const STORE_NAME = "renders";
/** Earlier cards could show an installed part in place of the project's own. */
const STORED_FORMAT = 2;
const MAX_STORED = 160;
/** A stuck IndexedDB (another tab mid-upgrade) must not hold up the app shell that awaits this. */
const HYDRATE_BUDGET_MS = 250;

interface StoredThumbnail {
  readonly format?: number;
  readonly blob: Blob;
  readonly version: number | null;
  readonly etag: string | null;
  readonly savedAt: number;
}

export interface ThumbnailEntry {
  readonly url: string;
  readonly blob: Blob;
  readonly version: number | null;
  readonly etag: string | null;
  /** This session has confirmed it is the server's render for `version`. */
  readonly current: boolean;
}

export interface ThumbnailFailure {
  readonly at: number;
  readonly version: number | null;
}

interface ThumbnailStore {
  readonly entries: Readonly<Record<string, ThumbnailEntry>>;
  readonly failures: Readonly<Record<string, ThumbnailFailure>>;
}

export const useThumbnailStore = create<ThumbnailStore>(() => ({ entries: {}, failures: {} }));

export const thumbnailKey = (environmentId: EnvironmentId | null | undefined, modelPath: string) =>
  `${environmentId ?? ""}\0${modelPath}`;

let database: Promise<IDBDatabase> | undefined;

/** A failed or blocked open, or a connection another tab closed, is forgotten so the next use reopens. */
function openDatabase() {
  if (database) return database;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    let blocked = false;
    const forget = () => {
      if (database === opening) database = undefined;
    };
    // No version: a newer build in another tab may have upgraded it, and this one opens that.
    const request = indexedDB.open(DATABASE_NAME);
    request.addEventListener("upgradeneeded", () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    });
    request.addEventListener("success", () => {
      const db = request.result;
      // Its caller already gave up; a later open makes its own connection.
      if (blocked) return db.close();
      // Step aside for another tab's upgrade instead of blocking it; the next use reopens.
      db.addEventListener("versionchange", () => {
        db.close();
        forget();
      });
      db.addEventListener("close", forget);
      resolve(db);
    });
    request.addEventListener("error", () => {
      forget();
      reject(request.error);
    });
    request.addEventListener("blocked", () => {
      blocked = true;
      forget();
      reject(new Error("Thumbnail cache is blocked."));
    });
  });
  database = opening;
  return opening;
}

async function withStore(mode: IDBTransactionMode, use: (store: IDBObjectStore) => void) {
  const transaction = (await openDatabase()).transaction(STORE_NAME, mode);
  use(transaction.objectStore(STORE_NAME));
  await new Promise<void>((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve());
    transaction.addEventListener("abort", () => reject(transaction.error));
    transaction.addEventListener("error", () => reject(transaction.error));
  });
}

function isStoredThumbnail(value: unknown): value is StoredThumbnail {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.blob instanceof Blob &&
    record.blob.size > 0 &&
    (record.version === null || typeof record.version === "number") &&
    (record.etag === null || typeof record.etag === "string") &&
    typeof record.savedAt === "number"
  );
}

async function readStored(): Promise<Array<[string, StoredThumbnail]>> {
  const stored: Array<[string, StoredThumbnail]> = [];
  await withStore("readonly", (store) => {
    const cursor = store.openCursor();
    cursor.addEventListener("success", () => {
      const at = cursor.result;
      if (!at) return;
      if (typeof at.key === "string" && isStoredThumbnail(at.value))
        stored.push([at.key, at.value]);
      at.continue();
    });
  });
  return stored;
}

export function persist(key: string, entry: ThumbnailEntry) {
  const record: StoredThumbnail = {
    format: STORED_FORMAT,
    blob: entry.blob,
    version: entry.version,
    etag: entry.etag,
    savedAt: Date.now(),
  };
  void withStore("readwrite", (store) => store.put(record, key)).catch(() => undefined);
}

/** Starts decoding off the main thread so an `<img>` given this URL paints without a blank frame. */
export function decodeImage(url: string): Promise<void> {
  const image = new Image();
  image.src = url;
  return image.decode().catch(() => undefined);
}

let hydration: Promise<void> | undefined;

/**
 * Loads the stored renders into memory once per launch. App start kicks it off beside the server
 * auth check and Home's route awaits it, so Home's first frame already has every cached picture.
 */
export function hydrateInkHomeThumbnails(): Promise<void> {
  return (hydration ??= (async () => {
    if (typeof indexedDB === "undefined") return;
    const loaded = readStored().then(
      (stored) => {
        stored.sort(([, left], [, right]) => right.savedAt - left.savedAt);
        const entries: Record<string, ThumbnailEntry> = {};
        const decoded: Array<Promise<void>> = [];
        for (const [key, record] of stored.slice(0, MAX_STORED)) {
          const url = URL.createObjectURL(record.blob);
          decoded.push(decodeImage(url));
          // Keep old pictures visible until the server confirms or replaces them.
          const current = record.format === STORED_FORMAT && record.version !== null;
          entries[key] = { url, ...record, current };
        }
        useThumbnailStore.setState((state) => ({ entries: { ...entries, ...state.entries } }));
        const evicted = stored.slice(MAX_STORED).map(([key]) => key);
        if (evicted.length > 0) {
          void withStore("readwrite", (store) => {
            for (const key of evicted) store.delete(key);
          }).catch(() => undefined);
        }
        return Promise.all(decoded);
      },
      () => {
        // A blocked or failed read gets another go the next time Home loads.
        hydration = undefined;
      },
    );
    const budget = new Promise<void>((resolve) => window.setTimeout(resolve, HYDRATE_BUDGET_MS));
    await Promise.race([loaded, budget]);
  })());
}
