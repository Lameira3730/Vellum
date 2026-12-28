import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

type OverlayEntry = { id: symbol; element: HTMLElement };
const overlayStack: OverlayEntry[] = [];
const overlayIds = new WeakMap<Element, symbol>();

function syncOverlayLayers() {
  overlayStack.forEach((entry, depth) => {
    entry.element.dataset.overlayDepth = String(depth);
    entry.element.style.setProperty("--vellum-overlay-layer", String(60 + depth * 2));
  });
}

/** Shared body portal and keyboard/focus behavior for application modal overlays. */
export function OverlayPortal({ children, className, dismiss, label, initialFocus = true, dismissOnBackdrop = false }: {
  children: ReactNode;
  className: string;
  dismiss?: () => void;
  label?: string;
  initialFocus?: boolean;
  dismissOnBackdrop?: boolean;
}) {
  const id = useRef(Symbol("vellum-overlay"));
  const root = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;

  useEffect(() => {
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!root.current) return;
    const entry = { id: id.current, element: root.current };
    overlayStack.push(entry);
    overlayIds.set(root.current, id.current);
    syncOverlayLayers();
    const getTop = () => overlayStack[overlayStack.length - 1]?.id === id.current;
    const focusables = () => Array.from(root.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    ) ?? []).filter((item) => item.getClientRects().length > 0);
    const focusInitial = () => {
      if (!initialFocus) return;
      (root.current?.querySelector<HTMLElement>("[autofocus]") ?? focusables()[0] ?? root.current)?.focus();
    };
    const keydown = (event: KeyboardEvent) => {
      if (!getTop()) return;
      if (event.key === "Escape") {
        if (root.current?.querySelector(".theme-card-menu, .css-snippet-menu, .shortcut-record.is-recording")) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        dismissRef.current?.();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusables();
      if (!items.length) { event.preventDefault(); root.current?.focus(); return; }
      const first = items[0], last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !root.current?.contains(document.activeElement))) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !root.current?.contains(document.activeElement))) {
        event.preventDefault(); first.focus();
      }
    };
    const focusin = (event: FocusEvent) => {
      if (getTop() && event.target instanceof Node && !root.current?.contains(event.target)) focusInitial();
    };
    document.addEventListener("keydown", keydown, true);
    document.addEventListener("focusin", focusin, true);
    focusInitial();
    return () => {
      const index = overlayStack.findIndex((item) => item.id === id.current);
      if (index >= 0) overlayStack.splice(index, 1);
      syncOverlayLayers();
      document.removeEventListener("keydown", keydown, true);
      document.removeEventListener("focusin", focusin, true);
      if (previousFocus.current?.isConnected) previousFocus.current.focus();
    };
  }, [initialFocus]);

  const registeredDepth = overlayStack.findIndex((item) => item.id === id.current);
  const depth = registeredDepth >= 0 ? registeredDepth : overlayStack.length;
  return createPortal(
    <div ref={root} className={className} data-overlay-depth={depth} style={{ "--vellum-overlay-layer": 60 + depth * 2 } as React.CSSProperties} tabIndex={-1} aria-label={label} onMouseDown={(event) => {
      if (dismissOnBackdrop && event.target === event.currentTarget && isTopOverlay(event.currentTarget)) dismissRef.current?.();
    }}>
      {children}
    </div>,
    document.body,
  );
}

export function isTopOverlay(element: Element | null): boolean {
  const overlay = element?.closest<HTMLElement>("[data-overlay-depth]");
  return !!overlay && overlayIds.get(overlay) === overlayStack[overlayStack.length - 1]?.id;
}
