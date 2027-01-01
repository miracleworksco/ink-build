import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { brandAppText, INK_APP_NAME } from "./features";
import { getDesktopUpdateInstallConfirmationMessage } from "../components/desktopUpdate.logic";
import {
  InkSseParser,
  inkAnswerError,
  inkJsonRequest,
  inkFetch,
  openInkEventsStream,
  resolveInkAssetUrl,
  sameInkApiTarget,
  scopeInkApiPath,
  setInkApiPrepareFetchForTests,
} from "./inkApi";

const ENV_A = "env-alpha" as EnvironmentId;
const ENV_B = "env-beta" as EnvironmentId;

afterEach(() => {
  setInkApiPrepareFetchForTests(null);
  vi.restoreAllMocks();
});

it("bounds a stalled panel read including the response body, and permits a fresh retry", async () => {
  const read = Promise.withResolvers<void>();
  const transport = vi
    .spyOn(globalThis, "fetch")
    .mockImplementationOnce(async (_, init) => {
      read.resolve();
      return new Response(
        new ReadableStream({
          start(controller) {
            init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
          },
        }),
      );
    })
    .mockResolvedValueOnce(Response.json({ ok: true }));
  const request = inkJsonRequest("/api/ink/export/options", undefined, null, { timeoutMs: 25 });
  await read.promise;
  expect(transport.mock.calls[0]?.[1]?.signal).toBeDefined();
  await expect(request).rejects.toThrow("Connection timed out");
  expect(transport.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect((await inkJsonRequest("/api/ink/export/options")).body).toEqual({ ok: true });
  expect(inkAnswerError({ ok: true, status: 200, body: null })).not.toContain("200");
});

describe("scopeInkApiPath", () => {
  it("scopes project engine routes to /api/ink/p/:projectId/...", () => {
    expect(scopeInkApiPath("/api/ink/state", "proj-1")).toBe("/api/ink/p/proj-1/state");
    expect(scopeInkApiPath("/api/ink/bundle?base=3", "proj/a")).toBe(
      "/api/ink/p/proj%2Fa/bundle?base=3",
    );
    expect(scopeInkApiPath("/api/ink/events", "proj-1")).toBe("/api/ink/p/proj-1/events");
    expect(scopeInkApiPath("/api/ink/overlays/solve", "proj-1")).toBe(
      "/api/ink/p/proj-1/overlays/solve",
    );
    expect(scopeInkApiPath("/api/ink/bom?bench=1", "proj-1")).toBe("/api/ink/p/proj-1/bom?bench=1");
  });

  it("keeps host-scoped and already-scoped routes untouched", () => {
    expect(scopeInkApiPath("/api/ink/home/projects", "proj-1")).toBe("/api/ink/home/projects");
    expect(scopeInkApiPath("/api/ink/examples", "proj-1")).toBe("/api/ink/examples");
    expect(scopeInkApiPath("/api/ink/cloud/status", "proj-1")).toBe("/api/ink/cloud/status");
    expect(scopeInkApiPath("/api/ink/model-thumbnail?path=/a.ink", "proj-1")).toBe(
      "/api/ink/model-thumbnail?path=/a.ink",
    );
    expect(scopeInkApiPath("/api/ink/p/other/state", "proj-1")).toBe("/api/ink/p/other/state");
    expect(scopeInkApiPath("/api/ink/state", null)).toBe("/api/ink/state");
  });
});

describe("resolveInkAssetUrl", () => {
  it("resolves signed relative URLs against the environment httpBaseUrl and fails closed when disconnected", () => {
    expect(
      resolveInkAssetUrl(
        ENV_A,
        "/api/ink/part-thumbnail?target=bolt&sig=abc",
        () => "https://box.tailnet:5743/",
      ),
    ).toBe("https://box.tailnet:5743/api/ink/part-thumbnail?target=bolt&sig=abc");
    expect(
      resolveInkAssetUrl(ENV_A, "/api/ink/part-thumbnail?target=bolt&sig=abc", () => null),
    ).toBeNull();
    expect(resolveInkAssetUrl(null, "/api/ink/part-thumbnail?target=bolt")).toBe(
      "/api/ink/part-thumbnail?target=bolt",
    );
    expect(resolveInkAssetUrl(ENV_A, "https://cdn.example.com/photo.jpg", () => null)).toBe(
      "https://cdn.example.com/photo.jpg",
    );
  });
});

describe("inkFetch", () => {
  it("uses same-origin fetch when environmentId is omitted", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
    await inkFetch(null, "/api/ink/state");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/ink/state",
      expect.objectContaining({ credentials: "same-origin" }),
    );
  });

  it("attaches Bearer/DPoP auth, scopes project path, and retries once on 401 DPoP rejection", async () => {
    const prepare = vi
      .fn()
      .mockResolvedValueOnce({
        url: "https://remote-a.example/api/ink/p/p1/inspect",
        httpBaseUrl: "https://remote-a.example",
        headers: { authorization: "DPoP tok-1", dpop: "proof-1" },
        accessToken: "tok-1",
      })
      .mockResolvedValueOnce({
        url: "https://remote-a.example/api/ink/p/p1/inspect",
        httpBaseUrl: "https://remote-a.example",
        headers: { authorization: "DPoP tok-2", dpop: "proof-2" },
        accessToken: "tok-2",
      });
    setInkApiPrepareFetchForTests(prepare);

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("unauthorized", { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    const res = await inkFetch({ environmentId: ENV_A, projectId: "p1" }, "/api/ink/inspect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ghost: true }),
    });

    expect(res.status).toBe(200);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(prepare).toHaveBeenNthCalledWith(1, {
      environmentId: ENV_A,
      method: "POST",
      path: "/api/ink/p/p1/inspect",
    });
    expect(prepare).toHaveBeenNthCalledWith(2, {
      environmentId: ENV_A,
      method: "POST",
      path: "/api/ink/p/p1/inspect",
      rejectedAccessToken: "tok-1",
    });
    const firstHeaders = fetchMock.mock.calls[0]?.[1]?.headers as Headers;
    const secondHeaders = fetchMock.mock.calls[1]?.[1]?.headers as Headers;
    expect(firstHeaders.get("Authorization")).toBe("DPoP tok-1");
    expect(firstHeaders.get("DPoP")).toBe("proof-1");
    expect(secondHeaders.get("Authorization")).toBe("DPoP tok-2");
    expect(secondHeaders.get("DPoP")).toBe("proof-2");
  });

  it("fails closed when a targeted remote environment is disconnected (never falls back to local)", async () => {
    setInkApiPrepareFetchForTests(async () => {
      throw new Error("The environment is not connected.");
    });
    const fetchMock = vi.spyOn(globalThis, "fetch");
    await expect(
      inkFetch({ environmentId: ENV_B, projectId: "p2" }, "/api/ink/state"),
    ).rejects.toThrow("The environment is not connected.");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("InkSseParser & openInkEventsStream", () => {
  it("parses split SSE frames, keep-alive comments, and CRLF boundaries", () => {
    const parser = new InkSseParser();
    const received: Array<{ event: string; data: string }> = [];
    parser.push(": keep-alive\r\nevent: ink\r\nda", (m) => received.push(m));
    expect(received).toHaveLength(0);
    parser.push('ta: {"type":"state"}\r\n\r\nevent: ink\ndata: line1\ndata: line2\n\n', (m) =>
      received.push(m),
    );
    expect(received).toEqual([
      { event: "ink", data: '{"type":"state"}' },
      { event: "ink", data: "line1\nline2" },
    ]);
  });

  it("streams authenticated SSE and obtains a fresh DPoP proof on reconnect", async () => {
    let proofCounter = 0;
    const prepare = vi.fn(async () => {
      proofCounter += 1;
      return {
        url: "https://remote-a.example/api/ink/p/p1/events",
        httpBaseUrl: "https://remote-a.example",
        headers: { authorization: "DPoP tok", dpop: `proof-${proofCounter}` },
        accessToken: "tok",
      };
    });
    setInkApiPrepareFetchForTests(prepare);

    const enc = new TextEncoder();
    const makeStreamResponse = (payload: string) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(enc.encode(payload));
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      );

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(makeStreamResponse('event: ink\ndata: {"seq":1}\n\n'))
      .mockResolvedValueOnce(makeStreamResponse('event: ink\ndata: {"seq":2}\n\n'));

    const messages: string[] = [];
    const handle = await new Promise<ReturnType<typeof openInkEventsStream>>((resolve) => {
      const stream = openInkEventsStream(
        { environmentId: ENV_A, projectId: "p1" },
        {
          initialReconnectDelayMs: 10,
          maxReconnectDelayMs: 20,
          onMessage: (msg) => {
            messages.push(msg.data);
            if (messages.length === 2) {
              stream.close();
              resolve(stream);
            }
          },
        },
      );
    });
    handle.close();

    expect(messages).toEqual(['{"seq":1}', '{"seq":2}']);
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it("takes a stream that says nothing more for dead, and opens another", async () => {
    const said = (payload: string) => {
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      void writable.getWriter().write(new TextEncoder().encode(payload));
      return new Response(readable);
    };
    const fetched = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(said('event: ink\ndata: {"seq":1}\n\n'))
      // The next request is sent down a dead connection too: no answer comes.
      .mockReturnValueOnce(new Promise<Response>(() => {}))
      .mockResolvedValueOnce(said('event: ink\ndata: {"seq":2}\n\n'));
    const messages: string[] = [];
    const stream = openInkEventsStream(null, {
      silentMs: 20,
      initialReconnectDelayMs: 1,
      onMessage: (message) => {
        messages.push(message.data);
        if (messages.length === 2) stream.close();
      },
    });
    await vi.waitFor(() => expect(messages).toEqual(['{"seq":1}', '{"seq":2}']));
    expect(fetched.mock.calls.map(([, init]) => init?.signal?.aborted)).toEqual([true, true, true]);
  });

  it("says so when nobody answers the first request either", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(globalThis, "fetch").mockReturnValue(new Promise<Response>(() => {}));
      const onSilent = vi.fn();
      const stream = openInkEventsStream(null, { silentMs: 20_000, onSilent, onMessage: () => {} });
      await vi.advanceTimersByTimeAsync(19_000);
      expect(onSilent).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(7_000);
      expect(onSilent).toHaveBeenCalled();
      stream.close();
    } finally {
      vi.useRealTimers();
    }
  });

  describe("after an hour asleep", () => {
    const encoder = new TextEncoder();
    /** A connection the test speaks down. */
    const line = () => {
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      const writer = writable.getWriter();
      return {
        response: new Response(readable),
        say: (text: string) => void writer.write(encoder.encode(text)).catch(() => {}),
      };
    };
    const nothing = () => new Promise<Response>(() => {});

    async function wake(answers: ReadonlyArray<() => Promise<Response>>) {
      vi.useFakeTimers();
      const first = line();
      const fetched = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(first.response);
      for (const answer of answers) fetched.mockImplementationOnce(answer);
      const said: string[] = [];
      const stream = openInkEventsStream(null, {
        silentMs: 20_000,
        onOpen: () => said.push("open"),
        onSilent: () => said.push("silent"),
        onError: () => said.push("error"),
        onMessage: ({ data }) => said.push(data),
      });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(said.splice(0)).toEqual(["open"]);
      // The machine sleeps: the clock goes on, its timers do not.
      vi.setSystemTime(Date.now() + 3_600_000);
      const aborted = () => fetched.mock.calls.map(([, init]) => init?.signal?.aborted);
      return {
        first,
        said,
        aborted,
        [Symbol.dispose]: () => {
          stream.close();
          vi.useRealTimers();
        },
      };
    }

    it("asks again within a second, and says nothing of it when answered", async () => {
      const second = line();
      using page = await wake([async () => second.response]);
      await vi.advanceTimersByTimeAsync(1_000);
      second.say("data: now\n\n");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(page.said).toEqual(["open", "now"]);
      expect(page.aborted()).toEqual([true, false]);
    });

    it("keeps an old stream that speaks, till the new one is open", async () => {
      const last = line();
      using page = await wake([nothing, async () => last.response]);
      await vi.advanceTimersByTimeAsync(1_000);
      page.first.say("data: here\n\n");
      await vi.advanceTimersByTimeAsync(500);
      expect(page.said).toEqual(["here"]);
      expect(page.aborted()).toEqual([false, false]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(page.said).toEqual(["here", "open"]);
      expect(page.aborted()).toEqual([true, true, false]);
    });

    it("says so a second after a request nobody answers, and goes on asking", async () => {
      const last = line();
      using page = await wake([nothing, nothing, async () => last.response]);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(page.said).toEqual(["silent"]);
      await vi.advanceTimersByTimeAsync(2_000);
      last.say("data: now\n\n");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(page.said).toEqual(["silent", "silent", "open", "now"]);
      expect(page.aborted()).toEqual([true, true, true, false]);
    });
  });

  it.each([
    ["kept alive", { silentMs: 20_000 }, true],
    ["of a sender that keeps none alive", {}, false],
  ])("never cuts a quiet stream %s", async (_, limit, keptAlive) => {
    vi.useFakeTimers();
    try {
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      const writer = writable.getWriter();
      const fetched = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(readable));
      const onError = vi.fn();
      const stream = openInkEventsStream(null, { ...limit, onError, onMessage: () => {} });
      for (let i = 0; i < 20; i += 1) {
        await vi.advanceTimersByTimeAsync(15_000);
        if (keptAlive) void writer.write(new TextEncoder().encode(":\n\n")).catch(() => {});
      }
      expect(fetched).toHaveBeenCalledTimes(1);
      expect(onError).not.toHaveBeenCalled();
      stream.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("brands T3 Code copy as Ink Build and compares InkApiTarget cleanly", () => {
    expect(INK_APP_NAME).toBe("Ink Build");
    expect(brandAppText("T3 Code on laptop did not answer")).toBe(
      "Ink Build on laptop did not answer",
    );
    expect(
      getDesktopUpdateInstallConfirmationMessage({
        availableVersion: "0.2.0",
        downloadedVersion: "0.2.0",
      }),
    ).toContain("restart Ink Build?");
    expect(
      sameInkApiTarget(
        { environmentId: ENV_A, projectId: "p1" },
        { environmentId: ENV_A, projectId: "p1" },
      ),
    ).toBe(true);
    expect(
      sameInkApiTarget(
        { environmentId: ENV_A, projectId: "p1" },
        { environmentId: ENV_A, projectId: "p2" },
      ),
    ).toBe(false);
  });
});
