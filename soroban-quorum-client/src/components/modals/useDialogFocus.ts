import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_ELEMENT_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_ELEMENT_SELECTOR)).filter(
    (element) => !element.hasAttribute("aria-hidden"),
  );
}

export function useDialogFocus(options: {
  isOpen: boolean;
  preventClose: boolean;
  onClose: () => void;
  dialogRef: RefObject<HTMLElement | null>;
}): void {
  const { isOpen, preventClose, onClose, dialogRef } = options;
  const previousActiveElementRef = useRef<HTMLElement | null>(null);
  const preventCloseRef = useRef(preventClose);
  const onCloseRef = useRef(onClose);

  preventCloseRef.current = preventClose;
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    previousActiveElementRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const dialogElement = dialogRef.current;
    if (dialogElement) {
      const focusableChildren = getFocusableElements(dialogElement);
      const initialFocusTarget = focusableChildren[0] ?? dialogElement;
      initialFocusTarget.focus();
    }

    function handleKeyDown(keyboardEvent: KeyboardEvent) {
      if (keyboardEvent.key === "Escape") {
        if (!preventCloseRef.current) {
          keyboardEvent.preventDefault();
          onCloseRef.current();
        }
        return;
      }

      if (keyboardEvent.key !== "Tab" || !dialogRef.current) {
        return;
      }

      const focusableChildren = getFocusableElements(dialogRef.current);
      if (focusableChildren.length === 0) {
        keyboardEvent.preventDefault();
        dialogRef.current.focus();
        return;
      }

      const firstFocusable = focusableChildren[0];
      const lastFocusable = focusableChildren[focusableChildren.length - 1];
      const currentFocus = document.activeElement;

      if (keyboardEvent.shiftKey) {
        if (currentFocus === firstFocusable || !dialogRef.current.contains(currentFocus)) {
          keyboardEvent.preventDefault();
          lastFocusable.focus();
        }
      } else if (currentFocus === lastFocusable || !dialogRef.current.contains(currentFocus)) {
        keyboardEvent.preventDefault();
        firstFocusable.focus();
      }
    }

    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      previousActiveElementRef.current?.focus();
    };
  }, [dialogRef, isOpen]);
}
