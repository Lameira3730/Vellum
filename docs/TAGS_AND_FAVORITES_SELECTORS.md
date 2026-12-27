# Tags and Favorites CSS selectors

These selectors are a stable styling surface. Theme CSS should use semantic tokens and must not depend on generated class names when a `data-vellum` selector exists.

| Selector | Element |
| --- | --- |
| `[data-vellum="notes-browser"]` | Notes browser root |
| `[data-vellum="documents-browser"]` | Documents browser root |
| `[data-vellum="workspaces-browser"]` | Workspaces browser root |
| `.library-filter-row` | Compact Favorites and tag filters |
| `.library-tag-filter` | Tag filter popover |
| `.library-bulk-toolbar` | Multi selection actions |
| `[data-vellum="resource-actions"]` | Resource contextual actions anchor |
| `[data-vellum="tag-manager"]` | Tag manager dialog |
| `[data-vellum="bulk-tag-dialog"]` | Bulk tag dialog |
| `[data-vellum="resource-tag"]` | Colored tag chip; `data-tag-id` identifies the stable tag |
| `[data-vellum="favorite-indicator"]` | Favorite indicator |
| `[data-dashboard-widget="true"][data-widget-type="favorites"]` | Favorites dashboard widget |

Tag colors are exposed through `--resource-tag-color` and `--resource-tag-ink`. The ink value is selected from the tag color's luminance so custom colors retain readable text contrast.
