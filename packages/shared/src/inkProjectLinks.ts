/**
 * How a project published on Ink Cloud is named outside the app (ink/platform/SPEC.md, section 5):
 * its page address, and the "Open in Ink Build" link that page offers.
 */

// Public links use Ink Build's own handler. The desktop renderer keeps its original storage origin.
export function inkDesktopScheme(development: boolean) {
  return development ? "inkbuild-dev" : "inkbuild";
}

export interface InkProjectLink {
  readonly owner: string;
  readonly project: string;
  /** Null for the latest release. */
  readonly release: number | null;
}

const OWNER = "(?=[a-z0-9-]{2,39}[/])[a-z0-9]+(?:-[a-z0-9]+)*";
const PROJECT = "[A-Za-z0-9][A-Za-z0-9._-]{0,63}";
const RELEASE = "[1-9][0-9]{0,8}";

// Desktop hands every handler its renderer's scheme in place of `inkbuild:`.
const OPEN_LINK = new RegExp(
  `^(?:inkbuild|t3code)(?:-dev)?://app/open\\?project=(${OWNER})/(${PROJECT})&release=(${RELEASE})$`,
);
const PAGE_PATH = new RegExp(
  `^/(${OWNER})/(${PROJECT})(?:/releases/(${RELEASE})(?:/files/.+)?)?/?$`,
);
const FULL_NAME = new RegExp(`^${OWNER}/${PROJECT}$`);

const readMatch = (match: RegExpExecArray | null): InkProjectLink | null =>
  match
    ? { owner: match[1]!, project: match[2]!, release: match[3] ? Number(match[3]) : null }
    : null;

/** Whether `owner/project` names a project Ink Cloud could have, so it is safe in a URL path. */
export const isInkProjectName = (owner: string, project: string) =>
  FULL_NAME.test(`${owner}/${project}`);

/** Reads exactly `inkbuild://app/open?project=<owner>/<name>&release=<n>`; null for anything else. */
export const parseInkOpenLink = (value: string): InkProjectLink | null =>
  readMatch(OPEN_LINK.exec(value));

/**
 * Reads what someone pasted: the "Open in Ink Build" link, or a project page's address with the
 * `origin` it is on, which only the server can check against its Ink Cloud.
 */
export function parsePastedInkProject(
  value: string,
): (InkProjectLink & { readonly origin: string | null }) | null {
  const text = value.trim();
  const link = parseInkOpenLink(text);
  if (link) return { ...link, origin: null };
  const address = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
  const page = readMatch(PAGE_PATH.exec(url.pathname));
  return page && { ...page, origin: url.origin };
}
