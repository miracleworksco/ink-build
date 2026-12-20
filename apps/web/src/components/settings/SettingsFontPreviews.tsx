import type { ServerProviderSkill } from "@t3tools/contracts";
import { preloadPatchFile } from "@pierre/diffs/ssr";
import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { useGT } from "gt-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useRef, useState } from "react";
import {
  ComposerPromptEditorTiptap as ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "../ComposerPromptEditorTiptap";
import { EMPTY_COMPOSER_CONTEXT_RECORDS } from "../composerContextPresentation";
import { terminalThemeFromApp } from "../ThreadTerminalDrawer";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { DEFAULT_COMPOSER_PLACEHOLDER } from "../../composerPlaceholder";
import { useDiffThemeName, type DiffThemeName } from "../../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import { hasCommandForKeyDown } from "~/shortcuts/dispatcher";
import { GhosttyTerminalSurface } from "@t3tools/terminal-ghostty/surface";
import { webGhosttyHost } from "~/terminal/ghostty/host";
import { Skeleton } from "../ui/skeleton";

const PREVIEW_SKILLS: ReadonlyArray<ServerProviderSkill> = [
  { name: "ink", path: ".agents/skills/ink/SKILL.md", enabled: true },
];

const PROMPT_PREVIEW_TEXT =
  "Use $ink to increase the M5 clearance holes in [mount.ink](mount.ink) to 5.5 mm. " +
  "Check the edge distance before exporting the motor mount.";

function noop() {}

export function PromptFontPreview() {
  const gt = useGT();
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  const [prompt, setPrompt] = useState(PROMPT_PREVIEW_TEXT);
  const [cursor, setCursor] = useState(PROMPT_PREVIEW_TEXT.length);
  const onChange = (nextValue: string, nextCursor: number) => {
    setPrompt(nextValue);
    setCursor(nextCursor);
  };
  return (
    <div className="mt-1 mb-2 rounded-lg border border-border bg-background px-3 py-2">
      <ComposerPromptEditor
        ariaLabel={gt`Prompt font preview`}
        editorRef={editorRef}
        value={prompt}
        cursor={cursor}
        contextRecords={EMPTY_COMPOSER_CONTEXT_RECORDS}
        skills={PREVIEW_SKILLS}
        disabled={false}
        placeholder={DEFAULT_COMPOSER_PLACEHOLDER}
        className="max-h-42"
        onChange={onChange}
        onPaste={noop}
      />
    </div>
  );
}

const DIFF_PREVIEW_PATCH = [
  "diff --git a/mount.ink b/mount.ink",
  "--- a/mount.ink",
  "+++ b/mount.ink",
  "@@ -1,3 +1,3 @@",
  " (param plate-thickness 5)",
  "-(param hole-d 5.2)",
  "+(param hole-d 5.5)",
  " (param min-edge 6)",
  "",
].join("\n");

// FileDiff remounts can retain unhighlighted frames after a race; use static highlighted HTML in shadow DOM.
function loadDiffPreviewHtml(theme: DiffThemeName): Promise<readonly string[]> {
  return preloadPatchFile({
    patch: DIFF_PREVIEW_PATCH,
    options: { diffStyle: "unified", theme, preferredHighlighter: PREFERRED_HIGHLIGHTER },
  }).then((results) => results.map((result) => result.prerenderedHTML));
}

// Unlayered shadow-root rules override Pierre surfaces with app code tokens to match the diff panel.
const DIFF_PREVIEW_THEME_BRIDGE = `
  :host {
    color: var(--code-foreground);
    background-color: var(--code-background);
    --diffs-fg: var(--code-foreground);
    --diffs-bg: var(--code-background);
    --diffs-light-bg: var(--code-background);
    --diffs-dark-bg: var(--code-background);
  }
  [data-diffs-header] {
    background-color: var(--code-background);
    color: var(--code-foreground);
  }
`;

// Each host is keyed by its html, so the ref callback runs once per document.
// React detaches a cleanup-less ref callback with null when an appearance switch drops the host.
function StaticDiffHtml({ html }: { html: string }) {
  const attachHtml = (host: HTMLDivElement | null) => {
    if (host === null) return;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    shadow.innerHTML = html;
    const bridge = document.createElement("style");
    bridge.textContent = DIFF_PREVIEW_THEME_BRIDGE;
    shadow.append(bridge);
  };
  return <div ref={attachHtml} />;
}

const diffPreviewHtmlAtom = Atom.family((theme: DiffThemeName) =>
  Atom.make(Effect.promise(() => loadDiffPreviewHtml(theme))).pipe(
    Atom.keepAlive,
    Atom.withLabel(`settings-diff-preview:${theme}`),
  ),
);

export function CodeFontPreview() {
  const resolvedTheme = useRenderedAppearance();
  const loadedHtml = AsyncResult.getOrElse(
    useAtomValue(diffPreviewHtmlAtom(useDiffThemeName(resolvedTheme))),
    () => null,
  );
  // An appearance switch keeps the previous theme's preview up while the new one renders.
  const [htmlByFile, setHtmlByFile] = useState(loadedHtml);
  if (loadedHtml !== null && loadedHtml !== htmlByFile) setHtmlByFile(loadedHtml);
  if (htmlByFile === null) return <Skeleton shape="card" className="mt-1 mb-2 h-32" />;
  return (
    <div className="mt-1 mb-2 space-y-2">
      {htmlByFile.map((html) => (
        <StaticDiffHtml key={html} html={html} />
      ))}
    </div>
  );
}

const TERMINAL_PROMPT =
  "\x1b[1;32m→\x1b[0m \x1b[1;36mmotor-mount\x1b[0m \x1b[1;34mgit:(\x1b[1;31mmain\x1b[1;34m)\x1b[0m \x1b[1;33m✗\x1b[0m ";
export const TERMINAL_PREVIEW_TRANSCRIPT =
  `${TERMINAL_PROMPT}ink check mount.ink\r\n` +
  '\x1b[32m{"ok": true,\x1b[0m\r\n' +
  ' "params": [\r\n' +
  '   {"name": "plate-thickness", "value": 5},\r\n' +
  '   {"name": "hole-d", "value": \x1b[36m5.5\x1b[0m},\r\n' +
  '   {"name": "min-edge", "value": 6}]}\r\n' +
  "\r\n" +
  `${TERMINAL_PROMPT}ink mesh mount.ink --out mount.stl\r\n` +
  '\x1b[32m{"ok": true, "watertight": true}\x1b[0m\r\n' +
  "\r\n" +
  TERMINAL_PROMPT;
const TERMINAL_PREVIEW_ROWS = TERMINAL_PREVIEW_TRANSCRIPT.split("\r\n").length;

function previewTerminalFont(family: string, size: number): { family?: string; size: number } {
  const trimmed = family.trim();
  return trimmed.length > 0 ? { family: trimmed, size } : { size };
}

export function TerminalFontPreview({ family, size }: { family: string; size: number }) {
  const gt = useGT();
  const mountRef = useRef<HTMLDivElement>(null);
  const [surface, setSurface] = useState<GhosttyTerminalSurface | null>(null);
  const [initialFont] = useState(() => previewTerminalFont(family, size));

  // The box grows with the font so the whole transcript shows without scrolling.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies the font to the Ghostty preview surface and resizes its DOM box to fit the rows
  useEffect(() => {
    if (!surface) return;
    void surface.setFont(previewTerminalFont(family, size)).then(() => {
      const mount = mountRef.current;
      if (!mount) return;
      // The border sits inside the box's height and is not part of the terminal's grid.
      const border = mount.offsetHeight - mount.clientHeight;
      mount.style.height = `${surface.heightForRows(TERMINAL_PREVIEW_ROWS) + border}px`;
      surface.fit();
    });
  }, [surface, family, size]);

  // Palette changes may preserve light/dark mode; re-read terminal tokens for every theme change.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes theme tokens read from the DOM's computed styles into the Ghostty preview surface
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount || !surface) return;
    surface.setTheme(terminalThemeFromApp(mount));
    const observer = new MutationObserver(() => surface.setTheme(terminalThemeFromApp(mount)));
    observer.observe(document.documentElement, { attributeFilter: ["class", "style"] });
    return () => observer.disconnect();
  }, [surface]);

  const mountSurface = (mount: HTMLDivElement) => {
    mountRef.current = mount;
    let cancelled = false;
    let created: GhosttyTerminalSurface | null = null;
    let lineLength = 0;

    const echo = (data: string) => {
      if (!created) return;
      if (data === "\r") {
        created.write(`\r\n${TERMINAL_PROMPT}`);
        lineLength = 0;
        return;
      }
      if (data === "\x7f" || data === "\b") {
        if (lineLength > 0) {
          created.write("\b \b");
          lineLength -= 1;
        }
        return;
      }
      if (data.startsWith("\x1b")) return;
      const printable = [...data]
        .filter((character) => character >= " " && character !== "\x7f")
        .join("");
      if (printable.length === 0) return;
      created.write(printable);
      lineLength += printable.length;
    };

    void GhosttyTerminalSurface.create(mount, {
      host: webGhosttyHost,
      theme: terminalThemeFromApp(mount),
      font: initialFont,
      onData: echo,
      onBinary: noop,
      onReply: noop,
      onResize: noop,
      onSelectionChange: noop,
      beforeKey: (event) =>
        event.key !== "Tab" && event.key !== "Escape" && !hasCommandForKeyDown(event),
      onLinkActivate: noop,
    }).then((next) => {
      if (cancelled) {
        next.dispose();
        return;
      }
      created = next;
      next.write(TERMINAL_PREVIEW_TRANSCRIPT);
      setSurface(next);
    });

    return () => {
      cancelled = true;
      created?.dispose();
      mountRef.current = null;
      setSurface(null);
    };
  };

  return (
    <div
      ref={mountSurface}
      // The preview fits its transcript; wheel input belongs to the Settings page.
      onWheelCapture={(event) => event.stopPropagation()}
      className="relative mt-1 mb-2 h-52 overflow-hidden rounded-lg border border-border"
      aria-label={gt`Terminal font preview`}
    />
  );
}
