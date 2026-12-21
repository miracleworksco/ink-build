import { SearchIcon } from "lucide-react";
import type { ReactNode, RefObject } from "react";

import { InputGroup, InputGroupAddon, InputGroupInput } from "../components/ui/input-group";
import { Kbd } from "../components/ui/kbd";

export function InkSearch({
  label,
  children,
  stopComposingEscape,
  inputRef,
  query,
  onQueryChange,
  onOpenFirst,
  onFocusFirst,
  ...groupProps
}: {
  readonly label: string;
  readonly className: string;
  readonly children?: ReactNode;
  readonly stopComposingEscape?: boolean;
  readonly inputRef?: RefObject<HTMLInputElement | null>;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly onOpenFirst: () => void;
  readonly onFocusFirst: () => void;
}) {
  return (
    <InputGroup role="search" aria-label={label} {...groupProps}>
      <InputGroupAddon>
        <SearchIcon aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        ref={inputRef}
        type="search"
        size="sm"
        value={query}
        aria-label={label}
        aria-keyshortcuts="/"
        placeholder={label}
        maxLength={120}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) {
            // Let the input method handle Escape without closing the Parts sheet.
            if (stopComposingEscape && event.key === "Escape") event.stopPropagation();
            return;
          }
          if (event.key === "Escape" && query) {
            event.preventDefault();
            event.stopPropagation();
            onQueryChange("");
          } else if (event.key === "Enter" && query.trim()) {
            event.preventDefault();
            onOpenFirst();
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            onFocusFirst();
          }
        }}
      />
      {children ??
        (query ? null : (
          <InputGroupAddon align="inline-end" className="pointer-coarse:hidden">
            <Kbd aria-hidden>/</Kbd>
          </InputGroupAddon>
        ))}
    </InputGroup>
  );
}
