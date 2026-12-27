export type PdfRect = { left: number; top: number; right: number; bottom: number };
export type PageRect = [number, number, number, number];

export function relativeSelectionRects(page: PdfRect, selection: PdfRect[]): PageRect[] {
  const width = page.right - page.left;
  const height = page.bottom - page.top;
  if (width <= 0 || height <= 0) return [];
  return selection.map((rect): PageRect => {
    const left = Math.max(page.left, rect.left);
    const top = Math.max(page.top, rect.top);
    return [(left - page.left) / width, (top - page.top) / height, Math.max(0, Math.min(rect.right, page.right) - left) / width, Math.max(0, Math.min(rect.bottom, page.bottom) - top) / height];
  }).filter((rect) => rect[2] > 0 && rect[3] > 0).slice(0, 200);
}

export function annotationRectStyle([x, y, width, height]: PageRect) {
  return { left: `${x * 100}%`, top: `${y * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` };
}
