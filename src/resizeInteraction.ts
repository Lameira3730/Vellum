import type { PointerEvent as ReactPointerEvent } from "react";

type ResizeInteractionOptions = {
  bodyClasses: string[];
  onMove: (event: PointerEvent) => void;
  onFinish: (committed: boolean) => void;
};

/** Captures one pointer and owns all temporary global resize interaction state. */
export function beginResizeInteraction(event: ReactPointerEvent<HTMLElement>, options: ResizeInteractionOptions): () => void {
  if (event.button !== 0 || !event.isPrimary) return () => undefined;
  event.preventDefault();
  event.stopPropagation();

  const target = event.currentTarget;
  const pointerId = event.pointerId;
  const classes = ["is-resizing-layout", ...options.bodyClasses];
  let finished = false;
  try { target.setPointerCapture(pointerId); } catch { /* Window listeners keep the resize usable when capture is unavailable. */ }
  document.body.classList.add(...classes);
  window.dispatchEvent(new CustomEvent("vellum:internal-drag-start", { detail: { kind: "layout-resize" } }));

  const removeListeners = () => {
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", cancel, true);
    window.removeEventListener("blur", cancel, true);
    target.removeEventListener("lostpointercapture", cancel);
  };
  const finish = (committed: boolean) => {
    if (finished) return;
    finished = true;
    removeListeners();
    document.body.classList.remove(...classes);
    if (target.hasPointerCapture?.(pointerId)) {
      try { target.releasePointerCapture(pointerId); } catch { /* Capture may already have been released by the platform. */ }
    }
    window.dispatchEvent(new CustomEvent("vellum:internal-drag-end"));
    options.onFinish(committed);
    window.dispatchEvent(new CustomEvent("vellum:layout-resize-end"));
  };
  const move = (next: PointerEvent) => {
    if (finished || next.pointerId !== pointerId) return;
    next.preventDefault();
    options.onMove(next);
  };
  const up = (next: PointerEvent) => {
    if (next.pointerId !== pointerId) return;
    next.preventDefault();
    options.onMove(next);
    finish(true);
  };
  const cancel = (next?: Event) => {
    if (next instanceof PointerEvent && next.pointerId !== pointerId) return;
    finish(false);
  };

  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", cancel, true);
  window.addEventListener("blur", cancel, true);
  target.addEventListener("lostpointercapture", cancel);
  return () => finish(false);
}
