import type { useGT } from "gt-react";
import { partDisplayName, type PartFacts } from "./inkProcurement.facts";

export function readablePartName(name: string) {
  return /^[a-z]+(?:[-_][a-z0-9]+)*$/.test(name)
    ? name[0]!.toUpperCase() + name.slice(1).replace(/[-_]/g, " ")
    : name;
}

export function partLabel(part: PartFacts & { readonly name: string }) {
  return part.category === "make" && !part.partNumber
    ? readablePartName(part.name)
    : partDisplayName(part);
}

export function printHeading(part: PartFacts, gt: ReturnType<typeof useGT>) {
  const material = part.details.find((detail) => detail.label === gt`Material`)?.value;
  if (!material) return null;
  const label = /^(petg|pla|abs|asa|tpu|pa|pc)$/i.test(material)
    ? material.toUpperCase()
    : material;
  return gt`3D print · ${{ material: label }}`;
}
