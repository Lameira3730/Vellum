# PDF annotation theme selectors

Community themes and user CSS may style the existing PDF viewer with these stable selectors. Annotation behavior stays in React and Rust.

| Selector or token | Purpose |
| --- | --- |
| `.pdf-text-layer` | PDF.js selectable page text. Keep its positioning and transparent glyphs to preserve selection alignment. |
| `.pdf-annotation-layer` | Page-relative annotation overlay. |
| `.pdf-annotation-mark[data-annotation-kind][data-annotation-color]` | A highlight or underline rectangle on a PDF page. |
| `.pdf-selection-menu` | Context menu after selecting PDF text. |
| `.pdf-annotation-list`, `.pdf-annotation-item[data-annotation-color]` | Optional annotation list and entries. |
| `--pdf-annotation-yellow`, `--pdf-annotation-green`, `--pdf-annotation-blue`, `--pdf-annotation-pink` | Annotation hues; choose distinguishable values on white PDF pages and theme surfaces. |

The overlay stores geometry as percentages of each page, so color and surface styling can change without altering saved coordinates.
