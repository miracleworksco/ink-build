import type { AuthkitIdentity } from "@t3tools/shared/connectAuth";
import { useState } from "react";

import { cn } from "../../lib/utils";

function initials(identity: AuthkitIdentity | null): string {
  const source = identity?.name ?? identity?.email ?? "";
  const letters = source
    .split(/[\s@._-]+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "");
  return letters.join("") || "?";
}

export function InkAccountAvatar({
  identity,
  className,
}: {
  readonly identity: AuthkitIdentity | null;
  readonly className?: string;
}) {
  const [pictureFailed, setPictureFailed] = useState(false);
  const picture = pictureFailed ? null : identity?.picture;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-2xs font-medium text-muted-foreground",
        className,
      )}
    >
      {picture ? (
        <img
          src={picture}
          alt=""
          referrerPolicy="no-referrer"
          className="size-full object-cover"
          onError={() => setPictureFailed(true)}
        />
      ) : (
        initials(identity)
      )}
    </span>
  );
}
