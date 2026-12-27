export type CapturedContextSelection = {
  anchor: number;
  head: number;
  from: number;
  to: number;
  inside: boolean;
};

/** Called before CodeMirror or the WebView can move the selection on right-click. */
export function captureContextSelection(anchor: number, head: number, pointerPosition: number | null): CapturedContextSelection {
  const from = Math.min(anchor, head);
  const to = Math.max(anchor, head);
  return { anchor, head, from, to, inside: from !== to && (pointerPosition === null || (pointerPosition >= from && pointerPosition < to)) };
}

/** An outside click uses the clicked position; an inside click keeps both selection ends. */
export function contextMenuSelection(captured: CapturedContextSelection, pointerPosition: number | null): { anchor: number; head: number } {
  if (captured.inside || pointerPosition === null) return { anchor: captured.anchor, head: captured.head };
  return { anchor: pointerPosition, head: pointerPosition };
}
