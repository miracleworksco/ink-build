// oxlint-disable effecttsgo/node-builtin-import -- Exercise actual SQLite files across process restarts.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { interruptedMessage, openJob, type Workspace } from "./job.ts";

function fixture() {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "durable-pi-"));
  onTestFinished(() => {
    vi.unstubAllGlobals();
    NodeFS.rmSync(cwd, { recursive: true, force: true });
  });
  return {
    cwd,
    file: NodePath.join(cwd, "work.sqlite"),
    thread: "drawing",
    model: {
      provider: "ink-private" as const,
      id: "local/model",
      name: "Local",
      context: 32768,
      output: 2048,
    },
    workspace: { instructions: "Design a part.", tools: [] },
    runId: "run1",
    messageId: "message1",
    input: "Make a plate.",
    resume: false,
    restartOf: undefined,
    progress: () => {},
  };
}

function answer(text: string, finish = "stop") {
  const body = [
    { delta: { role: "assistant", content: text }, finish_reason: null },
    { delta: {}, finish_reason: finish },
  ]
    .map(
      (choice) =>
        "data: " + JSON.stringify({ id: "answer", choices: [{ index: 0, ...choice }] }) + "\n\n",
    )
    .join("");
  return new Response(body + "data: [DONE]\n\n", {
    headers: { "content-type": "text/event-stream" },
  });
}

it.each([
  ["length", "A partial answer"],
  ["stop", ""],
])("can resume a saved but unfinished %s response", async (reason, text) => {
  const request = fixture();
  const upstream = vi.fn(async () => answer("Finished."));
  upstream.mockImplementationOnce(async () => answer(text, reason));
  vi.stubGlobal("fetch", upstream);
  const first = await openJob(request);
  expect(await first.wait()).toMatchObject({ status: "interrupted" });
  await first.close();
  const resume = await openJob({ ...request, runId: "run2", messageId: "resume", resume: true });
  try {
    expect(await resume.wait()).toEqual({ status: "completed", text: "Finished." });
    expect(upstream).toHaveBeenCalledTimes(2);
  } finally {
    await resume.close();
  }
});

it("recovers admission and the saved answer without another prompt or model call", async () => {
  const request = fixture();
  const upstream = vi.fn(async () => answer("One plate."));
  vi.stubGlobal("fetch", upstream);
  const initial = await openJob(request);
  await initial.close();
  expect(upstream).not.toHaveBeenCalled();
  const recover = {
    ...request,
    runId: "run2",
    messageId: "restart",
    restartOf: ["run1"],
    input: "Continue.",
  };
  for (const attempt of [recover, { ...recover, restartOf: ["skipped", "run2"], runId: "run3" }]) {
    const job = await openJob(attempt);
    try {
      expect(await job.wait()).toEqual({ status: "completed", text: "One plate." });
    } finally {
      await job.close();
    }
  }
  expect(upstream).toHaveBeenCalledTimes(1);
  await expect(openJob({ ...recover, restartOf: ["unrelated"] })).rejects.toThrow(
    /matching saved request/,
  );
  await expect(openJob({ ...request, thread: "other" })).rejects.toThrow(/another workspace/);
});

it("does not retry a possibly billed call, and only continues on an explicit resume", async () => {
  const request = fixture();
  const upstream = vi.fn(async () => answer("Resumed."));
  upstream.mockRejectedValueOnce(new Error("socket lost"));
  vi.stubGlobal("fetch", upstream);
  const first = await openJob(request);
  expect(await first.wait()).toEqual({ status: "interrupted", reason: interruptedMessage });
  await first.close();
  const replay = await openJob(request);
  expect(await replay.wait()).toMatchObject({ status: "interrupted" });
  await replay.close();
  expect(upstream).toHaveBeenCalledTimes(1);
  const resumed = await openJob({ ...request, runId: "run2", messageId: "resume", resume: true });
  expect(await resumed.wait()).toEqual({ status: "completed", text: "Resumed." });
  await resumed.close();
  expect(upstream).toHaveBeenCalledTimes(2);
});

it("distinguishes a local budget refusal from a possibly billed call", async () => {
  const request = fixture();
  vi.stubGlobal("fetch", async () =>
    Response.json(
      {
        type: "error",
        error: { type: "invalid_request_error", message: "Workspace model budget exhausted." },
      },
      { status: 402 },
    ),
  );
  const job = await openJob({
    ...request,
    model: { ...request.model, provider: "ink-openai", id: "gpt-6.3-astra" },
  });
  try {
    expect(await job.wait()).toMatchObject({
      status: "interrupted",
      reason: expect.stringContaining("budget"),
    });
  } finally {
    await job.close();
  }
});

it("does not resend the in-flight generation after an orderly server shutdown", async () => {
  const request = fixture();
  const sent = Promise.withResolvers<void>();
  const upstream = vi.fn(async (_url: string, _init: RequestInit) => answer("Continued."));
  upstream.mockImplementationOnce(async (_url, init) => {
    sent.resolve();
    return new Promise<Response>((_, reject) => {
      init.signal!.addEventListener("abort", () => reject(new Error("closed")), { once: true });
    });
  });
  vi.stubGlobal("fetch", upstream);
  const initial = await openJob(request);
  const waiting = initial.wait().catch(() => undefined);
  await sent.promise;
  await initial.close();
  await waiting;
  const restart = await openJob({
    ...request,
    runId: "run2",
    messageId: "recovery",
    restartOf: ["run1"],
  });
  try {
    expect(await restart.wait()).toEqual({ status: "interrupted", reason: interruptedMessage });
    expect(upstream).toHaveBeenCalledTimes(1);
  } finally {
    await restart.close();
  }
  const manual = await openJob({ ...request, resume: true, runId: "run3", messageId: "resume" });
  expect(await manual.wait()).toEqual({ status: "completed", text: "Continued." });
  await manual.close();
  expect(upstream).toHaveBeenCalledTimes(2);
});

it.each(["restart", "new message", "resume", "stop"])(
  "only continues a saved tool for a continuation (%s)",
  async (action) => {
    const started = Promise.withResolvers<void>();
    const large = "a".repeat(80_000) + "end of file";
    const records: string[] = [];
    const request = {
      ...fixture(),
      progress: vi.fn(),
      workspace: {
        instructions: "Use the tool.",
        tools: [
          {
            name: "read_ink",
            description: "Read a file",
            parameters: { type: "object", properties: {} },
            async execute(_args, { remember, signal }) {
              records.push(await remember("original", String(records.length)));
              if (records.length === 1) {
                started.resolve();
                await new Promise<void>((_, reject) =>
                  signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }),
                );
              }
              return { source: large };
            },
          },
        ],
      } satisfies Workspace,
    };
    const tool = {
      id: "answer",
      choices: [
        {
          index: 0,
          finish_reason: "tool_calls",
          delta: {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                type: "function",
                id: "t1",
                function: { name: "read_ink", arguments: "{}" },
              },
            ],
          },
        },
      ],
    };
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body));
      return bodies.length === 1
        ? new Response("data: " + JSON.stringify(tool) + "\n\ndata: [DONE]\n\n", {
            headers: { "content-type": "text/event-stream" },
          })
        : answer("Design read.");
    });
    const first = await openJob(request);
    const waiting = first
      .wait()
      .finally(() => first.close())
      .catch(() => undefined);
    await started.promise;
    if (action === "stop") await first.stop();
    else await first.close();
    await waiting;
    expect(request.progress).not.toHaveBeenCalledWith(expect.objectContaining({ failed: true }));
    if (action === "stop") {
      expect(records).toEqual(["0"]);
      return;
    }
    request.progress.mockClear();
    const second = await openJob({
      ...request,
      messageId: "resume",
      runId: "run3",
      input: "Just answer. No more tool calls.",
      restartOf: action === "restart" ? ["run2", "run1"] : undefined,
      resume: action === "resume",
    });
    try {
      expect(await second.wait()).toEqual({ status: "completed", text: "Design read." });
      expect(bodies).toHaveLength(2);
      if (action === "new message") {
        expect(records).toEqual(["0"]);
        expect(request.progress).not.toHaveBeenCalledWith(
          expect.objectContaining({ type: "tool" }),
        );
        expect(bodies[1]).toContain("Just answer.");
      } else {
        expect(records).toEqual(["0", "0"]);
        expect(bodies[1]).toContain(large);
        expect(bodies[1]).not.toContain("Just answer.");
      }
    } finally {
      await second.close();
    }
  },
);

it("never substitutes a fresh conversation for missing saved history", async () => {
  const upstream = vi.fn(async () => answer("Unexpected"));
  vi.stubGlobal("fetch", upstream);
  const request = fixture();
  await expect(openJob({ ...request, requireHistory: true })).rejects.toThrow(/incomplete/);
  await expect(openJob({ ...request, resume: true })).rejects.toThrow(/incomplete/);
  expect(upstream).not.toHaveBeenCalled();
});
