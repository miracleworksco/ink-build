/**
 * Agent control of Ink Build's live viewer. The server sends a `viewer_control` event down the
 * project's Ink event stream; the tab showing that thread's model applies it through the same state
 * as the viewer's own buttons and answers at `/api/ink/viewer-control-reply`.
 */

export type InkViewerAxis = "x" | "y" | "z";
export type InkViewerView = "front" | "back" | "left" | "right" | "top" | "bottom" | "iso" | "home";
export type InkViewerPartsAction =
  | "select"
  | "isolate"
  | "hide"
  | "show"
  | "show_all"
  | "clear_selection";
/** `center`: between the parts' box centers. `gap`: between their boxes, a lower bound on clearance. */
export type InkMeasureBasis = "center" | "gap";
export type InkVec3 = readonly [number, number, number];

/** One end of a measurement: a part (instance path or name) or a world point, assembled, in mm. */
export interface InkMeasureEnd {
  readonly part?: string;
  readonly pointMm?: InkVec3;
}

export type InkViewerControlCommand =
  | { readonly kind: "explode"; readonly factor: number }
  | {
      readonly kind: "section_cut";
      readonly clear?: boolean;
      readonly axis?: InkViewerAxis;
      /** Signed mm from the model box's mid-plane along `axis`, as the slider reads out. */
      readonly offsetMm?: number;
      /** 0 at the box's low side of `axis`, 1 at its high side. */
      readonly normalized?: number;
      /** Keep the half on the axis's negative side. */
      readonly flipped?: boolean;
    }
  | {
      readonly kind: "measure";
      readonly clear?: boolean;
      readonly from?: InkMeasureEnd;
      readonly to?: InkMeasureEnd;
      readonly basis?: InkMeasureBasis;
    }
  | {
      readonly kind: "parts";
      readonly action: InkViewerPartsAction;
      readonly parts?: readonly string[];
    }
  | { readonly kind: "view"; readonly view: InkViewerView | "selection" };

export type InkViewerControlKind = InkViewerControlCommand["kind"];

export interface InkViewerControlEvent {
  readonly type: "viewer_control";
  readonly request_id: string;
  /** The bot thread asking; another conversation's tab declines. */
  readonly origin: string | null;
  /** The scene the server saw; a tab showing any other declines as stale. */
  readonly bundle_revision: number;
  readonly instance_id: string | null;
  readonly command: InkViewerControlCommand;
}

/** What every viewer control leaves on screen, so the agent knows the whole state after a call. */
export interface InkViewerControlState {
  readonly bundleRevision: number;
  readonly explode: { readonly open: boolean; readonly factor: number };
  readonly sectionCut: {
    readonly active: boolean;
    readonly axis: InkViewerAxis;
    readonly positionMm: number | null;
    readonly offsetMm: number | null;
    readonly normalized: number | null;
    readonly flipped: boolean;
    readonly rangeMm: readonly [number, number] | null;
  };
  readonly selected: readonly string[];
  readonly isolated: boolean;
  readonly hidden: readonly string[];
  readonly measuring: boolean;
}

export interface InkMeasurement {
  readonly distanceMm: number;
  readonly dxMm: number;
  readonly dyMm: number;
  readonly dzMm: number;
  readonly from: { readonly part: string | null; readonly pointMm: InkVec3 };
  readonly to: { readonly part: string | null; readonly pointMm: InkVec3 };
  readonly basis: InkMeasureBasis | "points";
  /** What the number is between, said plainly, including that it is an estimate where it is. */
  readonly note: string;
}

export interface InkViewerControlResult {
  readonly state: InkViewerControlState;
  readonly measurement?: InkMeasurement;
  /** Part names that matched nothing on screen; the call still applied the rest. */
  readonly unmatched?: readonly string[];
}

export type InkViewerDeclineReason =
  /** The tab shows another revision or model than the server asked about. */
  | "stale_model"
  /** No scene on screen: hidden tab, covered stage, building, or annotating. */
  | "not_shown"
  /** The tab shows another conversation. */
  | "other_chat"
  /** The command could not apply (no part matched, nothing to measure). */
  | "invalid";

export type InkViewerControlReply =
  | {
      readonly request_id: string;
      readonly ok: true;
      readonly result: InkViewerControlResult;
    }
  | {
      readonly request_id: string;
      readonly ok: false;
      readonly reason: InkViewerDeclineReason;
      readonly detail?: string;
    };
