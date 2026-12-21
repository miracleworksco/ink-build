import type { AuthkitIdentity } from "@t3tools/shared/connectAuth";
import { useState } from "react";

import { cn } from "../../lib/utils";

function initials(identity: AuthkitIdentity | null): string {
  const source = identity?.name?.trim() || identity?.email?.split("@")[0] || "";
  const letters = source
    .split(/[\s@._-]+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => Array.from(part)[0]?.toUpperCase() ?? "");
  return letters.join("") || "?";
}

export function InkAccountAvatar({
  identity,
  className,
}: {
  readonly identity: AuthkitIdentity | null;
  readonly className?: string;
}) {
  const [failedPicture, setFailedPicture] = useState<string | null>(null);
  const picture = identity?.picture === failedPicture ? null : identity?.picture;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary/12 text-2xs font-semibold text-primary",
        className,
      )}
    >
      {picture ? (
        <img
          src={picture}
          alt=""
          referrerPolicy="no-referrer"
          className="size-full object-cover"
          onError={() => setFailedPicture(picture)}
        />
      ) : (
        initials(identity)
      )}
    </span>
  );
}
