import { msg } from "gt-react";

import { m } from "../../i18n/messages";
import {
  formatInkError,
  getInkCloudHeadersForHost,
  inkAnswerError,
  inkFetch,
  inkJsonRequest,
  type InkApiTarget,
  type InkJsonAnswer,
} from "../inkApi";
import { isRecord } from "../inkUtil";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
// Exceeds server worst-case (120 s CLI share export + 135 s slow cloud upload + margin).
const SHARE_TIMEOUT_MS = 270_000;
const DELETE_TIMEOUT_MS = 35_000;

export interface InkShareResult {
  readonly id: string;
  readonly url: string;
}

interface ShareFailure {
  readonly ok: false;
  readonly code: string | null;
  readonly error: string;
}

function shareFailure(answer: InkJsonAnswer): ShareFailure {
  return {
    ok: false,
    code: typeof answer.body?.code === "string" ? answer.body.code : null,
    error: inkAnswerError(answer),
  };
}

function isSafeShareUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const parsed = new URL(value);
    const secure =
      parsed.protocol === "https:" ||
      (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname));
    return secure && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export type ShareAction = { create: string | null } | { remove: string };

export async function updateInkShare(
  target: InkApiTarget | null,
  signal: AbortSignal,
  action: ShareAction,
): Promise<ShareFailure | { ok: true; share: InkShareResult } | { ok: true; removedId: string }> {
  try {
    const headers = await getInkCloudHeadersForHost(target, signal);
    if ("remove" in action) {
      const response = await inkFetch(
        target,
        `/api/ink/share/${encodeURIComponent(action.remove)}`,
        {
          method: "DELETE",
          cache: "no-store",
          headers,
          signal: AbortSignal.any([signal, AbortSignal.timeout(DELETE_TIMEOUT_MS)]),
        },
      );
      const parsed: unknown = await response.json().catch(() => null);
      return response.ok
        ? { ok: true, removedId: action.remove }
        : shareFailure({
            ok: false,
            status: response.status,
            body: isRecord(parsed) ? parsed : null,
          });
    }

    const answer = await inkJsonRequest(
      "/api/ink/share",
      action.create ? { title: action.create } : {},
      target,
      { headers, signal, timeoutMs: SHARE_TIMEOUT_MS },
    );
    const { body } = answer;
    if (!answer.ok || !body) return shareFailure(answer);
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id || !isSafeShareUrl(body.url)) {
      return {
        ok: false,
        code: "invalid-response",
        error: m(msg`Ink Cloud returned an invalid share link.`),
      };
    }
    return { ok: true, share: { id, url: body.url } };
  } catch (error) {
    return { ok: false, code: "network", error: formatInkError(error) };
  }
}
