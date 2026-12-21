// oxlint-disable effecttsgo/node-builtin-import -- Camera transport and local transcoder.
// oxlint-disable effecttsgo/global-timers -- Node transport deadlines are canceled on socket or scope teardown.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeTls from "node:tls";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { inkTreeDetached, stopInkTree } from "./inkUtil.ts";
import { findExecutable } from "./slicerBridge.ts";
import { refusal, rtspCameraModels, type Printer } from "./printersStore.ts";

const maxFrame = 4 * 1024 * 1024;
export function jpegReader(native: boolean) {
  let buffer: Buffer = Buffer.alloc(0);
  return (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    const frames: Buffer[] = [];
    while (buffer.length >= (native ? 16 : 4)) {
      const offset = native ? 16 : 0;
      const end = native
        ? offset + buffer.readUInt32LE()
        : buffer.indexOf(Buffer.from([255, 217])) + 2;
      if (end === 1 && !native) break;
      if (end < offset + 4 || end > maxFrame) throw Error();
      if (end > buffer.length) break;
      const jpeg = buffer.subarray(offset, end);
      if (jpeg.readUInt16BE() !== 0xffd8 || jpeg.readUInt16BE(jpeg.length - 2) !== 0xffd9)
        throw Error();
      frames.push(jpeg);
      buffer = buffer.subarray(end);
    }
    if (buffer.length > maxFrame) throw Error();
    return frames;
  };
}
/** Build the ffconcat stdin payload for Bambu RTSPS cameras (port 322). */
export function rtspManifest(p: Printer) {
  return (
    "ffconcat version 1.0\nfile 'rtsps://bblp:" +
    p.accessCode +
    "@" +
    p.host +
    ":322/streaming/live/1'\noption rtsp_transport tcp\noption tls_verify 0\n"
  );
}

/**
 * ffmpeg on PATH, or where Homebrew, Linux distributions and common Windows installs put it. A
 * desktop app launched from the Dock or Start menu often has a shorter PATH than a terminal.
 */
export function findFfmpeg(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
): string | null {
  const windows = (root: string | undefined, ...rest: string[]) =>
    root ? [NodePath.join(root, ...rest)] : [];
  return findExecutable(["ffmpeg"], {
    installed:
      platform === "win32"
        ? [
            ...windows(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", "ffmpeg.exe"),
            ...windows(env.USERPROFILE, "scoop", "shims", "ffmpeg.exe"),
            ...windows(env.ProgramData, "chocolatey", "bin", "ffmpeg.exe"),
            ...windows(env.ProgramFiles, "ffmpeg", "bin", "ffmpeg.exe"),
            String.raw`C:\ffmpeg\bin\ffmpeg.exe`,
          ]
        : ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"],
    env,
    platform,
  });
}

export const FFMPEG_MISSING =
  "Camera needs ffmpeg to show this printer's video. Install ffmpeg, then start the camera again.";

export interface CameraOptions {
  /** The printer's JPEG stream port. */
  readonly port?: number;
  /** The transcoder for RTSPS cameras; found on this machine when not given. */
  readonly ffmpeg?: string | null;
}

/**
 * The printer's live video as MJPEG parts. An RTSPS camera without ffmpeg on this machine errors
 * the stream with {@link FFMPEG_MISSING}. Tests point the options at local stand-ins.
 */
export function camera(p: Printer, { port = 6000, ffmpeg }: CameraOptions = {}) {
  let stop = () => {};
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const native = !rtspCameraModels.includes(p.model);
      const read = jpegReader(native);
      let closed = false;
      let dispose = () => {};
      const finish = () => {
        if (!closed) {
          stop();
          controller.close();
        }
      };
      const watchdog = setTimeout(finish, 20_000);
      stop = () => {
        closed = true;
        clearTimeout(watchdog);
        dispose();
      };
      const onData = (chunk: Buffer) => {
        if (closed) return;
        try {
          for (const jpeg of read(chunk)) {
            // Only a frame the viewer takes keeps the stream alive: a stalled one lets it close.
            if ((controller.desiredSize ?? 0) <= 0) continue;
            watchdog.refresh();
            controller.enqueue(
              Buffer.concat([
                Buffer.from(
                  "--ink\r\nContent-Type: image/jpeg\r\nContent-Length: " +
                    jpeg.length +
                    "\r\n\r\n",
                ),
                jpeg,
                Buffer.from("\r\n"),
              ]),
            );
          }
        } catch {
          finish();
        }
      };
      if (native) {
        const socket = NodeTls.connect({ host: p.host, port, rejectUnauthorized: false }, () => {
          const hello = Buffer.alloc(80);
          hello.writeUInt32LE(64);
          hello.writeUInt32LE(0x3000, 4);
          hello.write("bblp", 16);
          hello.write(p.accessCode, 48);
          socket.write(hello);
        });
        dispose = () => socket.destroy();
        socket.on("data", onData).on("error", finish).on("close", finish);
      } else {
        const transcoder = ffmpeg === undefined ? findFfmpeg() : ffmpeg;
        if (!transcoder) {
          stop();
          controller.error(refusal(FFMPEG_MISSING));
          return;
        }
        // Feed the stream URL on stdin so the access code stays out of process listings.
        const child = NodeChildProcess.spawn(
          transcoder,
          [
            "-loglevel",
            "quiet",
            "-protocol_whitelist",
            "pipe,tcp,tls,rtp,udp,rtsps,rtsp,crypto",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            "pipe:0",
            "-an",
            "-vf",
            "fps=8,scale=960:-2",
            "-f",
            "mjpeg",
            "pipe:1",
          ],
          { stdio: ["pipe", "pipe", "ignore"], detached: inkTreeDetached(), windowsHide: true },
        );
        // A package manager's ffmpeg may be a launcher shim; stop the real one under it too.
        dispose = () => stopInkTree(child);
        child.on("error", finish).on("close", finish);
        child.stdin.on("error", finish);
        child.stdout.on("data", onData);
        child.stdin.end(rtspManifest(p));
      }
    },
    cancel() {
      stop();
    },
  });
}
