import test from "node:test";
import assert from "node:assert/strict";
import { annotationRectStyle, relativeSelectionRects } from "../src/data/pdfAnnotationGeometry.ts";
import { pdfPageReference } from "../src/data/externalLinks.ts";

test("page relative rectangles align at fit and manual zoom", () => {
  const atOne = relativeSelectionRects({ left: 10, top: 20, right: 610, bottom: 820 }, [{ left: 70, top: 180, right: 310, bottom: 204 }]);
  const atTwo = relativeSelectionRects({ left: 10, top: 20, right: 1210, bottom: 1620 }, [{ left: 130, top: 340, right: 610, bottom: 388 }]);
  assert.deepEqual(atOne, atTwo);
  assert.deepEqual(annotationRectStyle(atOne[0]), { left: "10%", top: "20%", width: "40%", height: "3%" });
});

test("selection rectangles are clipped to their page and empty areas are discarded", () => {
  assert.deepEqual(relativeSelectionRects({ left: 0, top: 0, right: 100, bottom: 100 }, [{ left: -10, top: 10, right: 20, bottom: 30 }, { left: 110, top: 0, right: 120, bottom: 20 }]), [[0, 0.1, 0.2, 0.2]]);
});

test("portable PDF links resolve a stable document ID and page", () => {
  const id = "58d655b3-b686-4f2e-bd22-d995364e5b6d";
  assert.deepEqual(pdfPageReference(`vellum-pdf/${id}#page=14`), { documentId: id, page: 14 });
  assert.equal(pdfPageReference(`vellum-pdf/${id}#page=0`), null);
  assert.equal(pdfPageReference("https://example.com"), null);
});
