import { T } from "gt-react";
import { INK_APP_NAME } from "~/ink/features";
import { cn } from "~/lib/utils";

import { CommandBlock } from "./CommandBlock";

/** Link to the source setup instructions for the other computer. */
export function InstallT3Commands({
  command,
  className,
}: {
  readonly command: string;
  readonly className?: string;
}) {
  return (
    <div className={cn("space-y-2", className)}>
      <a
        className="text-xs underline"
        href="https://github.com/miracleworksco/ink-build#build-from-source"
        target="_blank"
        rel="noreferrer noopener"
      >
        {INK_APP_NAME}
      </a>
      <p className="text-xs text-muted-foreground">
        <T>Then</T>
      </p>
      <CommandBlock command={command} />
      <p className="text-xs text-muted-foreground">
        <T>
          Skip the install if you already have <code className="font-mono">t3</code>. If{" "}
          <code className="font-mono">t3</code> is not found after installing, add the folder the
          installer names to your PATH.
        </T>
      </p>
    </div>
  );
}
