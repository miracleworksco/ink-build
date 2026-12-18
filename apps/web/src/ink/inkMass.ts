import { getActiveLocale } from "../i18n/messages";

import type { InkEngineStateSummary } from "./viewer/types";

export interface InkModelMass {
  readonly grams: number;
  readonly unweighed: number;
}

export function modelMass(mass: InkEngineStateSummary["mass"]): InkModelMass | null {
  if (!mass) return null;
  const unweighed =
    mass.parts != null && mass.weighed_parts != null ? mass.parts - mass.weighed_parts : 0;
  const grams = unweighed > 0 ? mass.weighed_g : mass.total_g;
  return grams != null && Number.isFinite(grams) && grams > 0 ? { grams, unweighed } : null;
}

export function formatGrams(grams: number | undefined): string | null {
  if (grams === undefined || !Number.isFinite(grams)) return null;
  const kg = grams >= 1000;
  const format = new Intl.NumberFormat(
    getActiveLocale(),
    grams > 0 && grams < 0.01 ? { maximumSignificantDigits: 2 } : { maximumFractionDigits: 3 },
  );
  return kg ? `${format.format(grams / 1000)} kg` : `${format.format(grams)} g`;
}
