# Vellum Theme Creator Kit

This folder is a clean, editable starter theme. It contains no account, library, Space, note, document, task, calendar, workspace, preference, or machine-path data. Replace the sample logo, wallpaper, preview, and theme identity before sharing.

## Create

1. Edit `manifest.json`: use a unique lowercase ID containing only `a-z`, digits, and hyphens; set your name, author, version, description, and supported color modes. Keep `formatVersion` at `1`, `compatibleThemeApiVersion` at `"1"`, and `stylesheet` at `"theme.css"`.
2. Edit `theme.css` using the variables/selectors below. Keep all referenced assets in the package's top-level `assets/` directory, list each path in `assets`, and use only local declared assets.
3. Replace `preview.png` with a PNG no larger than 5 MB. Keep the filename unchanged.
4. Change `branding.logo` and `backgroundImage` to declared local assets, or omit either property. The example assets are safe local SVGs.

## Package and install

Create a ZIP archive whose root contains `manifest.json`, `theme.css`, `preview.png`, `README.md`, and `assets/` with the declared assets. Rename the ZIP to `<your-theme-id>.veltheme`. Do not add a containing folder level. In Vellum open **Settings → Appearance → Import theme…**, select the `.veltheme`, review its preview, then install it. The importer validates paths, manifest fields, CSS resource references, image types, and package size before installation.

## Share

Share the `.veltheme` file directly. It is an offline ZIP package and includes only the theme files you put in it. Check the manifest ID, author, README, preview, and every asset before distributing. No personal layouts or configuration scheme are included in this starter.

## Manifest properties supported by Theme API 1

| Property | Meaning and accepted values |
| --- | --- |
| `formatVersion` | Required integer `1`. |
| `id` | Required unique ID: lowercase ASCII letters, digits, hyphens; max 80 chars; cannot be `vellum-default`. |
| `name`, `author` | Required non-empty strings, max 120 chars each. |
| `themeVersion` | Required string, max 40 chars. |
| `compatibleThemeApiVersion` | Required string `"1"`. |
| `description` | Optional string. |
| `stylesheet` | Required exact path `theme.css`. |
| `preview` | Optional exact path `preview.png` (PNG, max 5 MB). |
| `backgroundImage` | Optional declared local `assets/...` image. |
| `colorModes` | Optional array of `light`, `dark`, `system`. |
| `assets` | Required array of unique flat paths under `assets/`; accepted extensions: PNG, JPEG, WebP, SVG, WOFF2, TTF, OTF. SVG cannot contain script or external/data references. |
| `branding.logo`, `branding.logoAlt` | Optional declared local asset path and accessible label. |
| `appearanceDefaults.material` | Optional `solid` or `translucent`. |
| `appearanceDefaults.opacity` | Optional number; the app clamps to its supported range. |
| `appearanceDefaults.blurLevel` | Optional number; the app clamps to platform-supported levels. |
| `layout.wallpaper.positionX`, `positionY` | Optional percentages from 0 to 100. |
| `layout.wallpaper.size` | `cover`, `contain`, `auto`, or one/two `px`, `%`, `vw`, `vh` lengths (0–4000). |
| `layout.wallpaper.repeat` | `repeat`, `repeat-x`, `repeat-y`, `no-repeat`, `space`, `round`. |
| `layout.logo.size`, `maxHeight` | Optional integer pixels from 1 to 512. |
| `layout.logo.objectFit` | `contain`, `cover`, `fill`, `none`, `scale-down`. |
| `layout.logo.padding` | Optional integer pixels from 0 to 128. |
| `layout.logo.offsetX`, `offsetY` | Optional integer pixels from -256 to 256. |

## CSS compatibility surface

The supported, current semantic tokens are `--canvas-opaque`, `--sidebar-opaque`, `--surface-opaque`, `--surface-hover-opaque`, `--surface-selected-opaque`, `--canvas`, `--sidebar`, `--surface`, `--surface-hover`, `--surface-selected`, `--text-primary`, `--text-secondary`, `--text-tertiary`, `--border-subtle`, `--overlay`, `--elevation-dialog`, `--font-ui`, `--font-brand`, `--text-ui`, `--text-meta`, `--text-section`, `--text-page`, `--icon-size`, `--icon-stroke`, `--nav-height`, `--control-height`, `--radius-control`, `--radius-dialog`, `--focus-ring`, `--background-opacity`, and `--app-background-image`.

Dashboard tokens currently defined in the app are `--dashboard-grid-gap`, `--dashboard-grid-row-height`, `--dashboard-grid-guide`, `--dashboard-handle-size`, `--dashboard-edge-hit-area`, `--dashboard-edge-hit-length`, `--dashboard-handle-inset`, `--dashboard-handle-radius`, `--dashboard-handle-shadow`, `--dashboard-preview-surface`, `--dashboard-preview-radius`, and `--dashboard-widget-radius`.

Statistics tokens currently defined in the app are `--statistics-bar`, `--statistics-bar-hover`, `--statistics-grid-line`, `--statistics-heatmap-0` through `--statistics-heatmap-4`, `--statistics-section-gap`, `--statistics-cell-size`, `--statistics-goal-track`, `--statistics-goal-fill`, `--statistics-goal-complete`, and `--statistics-goal-popover-width`. Heatmap levels map from no activity (`0`) through the busiest activity (`4`). These tokens use semantic defaults and can be overridden in light/dark theme scopes.

Engine-mapped image/layout tokens are `--theme-wallpaper-position-x`, `--theme-wallpaper-position-y`, `--theme-wallpaper-size`, `--theme-wallpaper-repeat`, `--theme-logo-size`, `--theme-logo-max-height`, `--theme-logo-object-fit`, `--theme-logo-padding`, `--theme-logo-offset-x`, and `--theme-logo-offset-y`. `--app-background-image-blur` is consumed by the backdrop; theme `appearanceDefaults.blurLevel` selects the native material preset through the app.

Stable useful selectors include `.app-shell`, `.app-background`, `.sidebar`, `.sidebar-content`, `.sidebar-material`, `.brand`, `.brand img`, `.nav-row`, `.space-list`, `.space-row`, `.space-row-wrap`, `.space-menu-trigger`, `.space-context-menu`, `.main-workspace`, `.topbar`, `.content-area`, `.page`, `.page-header`, `.dashboard-view`, `.dashboard-grid`, `.dashboard-grid-item`, `.dashboard-widget`, `.dashboard-widget-header`, `.dashboard-row`, `.statistics-page`, `.statistics-filters`, `.statistics-custom-range`, `.statistics-tracking-notice`, `.statistics-metrics`, `.statistics-metric`, `.statistics-primary-metric`, `.statistics-section`, `.statistics-section-heading`, `.statistics-aggregation`, `.statistics-chart`, `.statistics-chart-bar`, `.statistics-chart-labels`, `.statistics-heatmap`, `.statistics-heatmap-day`, `.statistics-heatmap-legend`, `.statistics-space-list`, `.statistics-session-list`, `.statistics-unallocated`, `.statistics-goals`, `.statistics-goals-heading`, `.statistics-goal-list`, `.statistics-goal-progress`, `.statistics-goal-toggle`, `.statistics-goal-actions`, `.statistics-goal-popover`, `.workspace-pane`, `.pane-header`, `.pane-content`, `.pane-tabs`, `.pane-tab`, `.note-editor`, `.note-editor-view`, `.cm-editor`, `.pdf-viewer`, `.pdf-toolbar`, `.pdf-page`, `.calendar-view`, `.tasks-view`, `.setting-group`, `.button`, `.icon-button`, `.list-row`, `.resource-actions-menu`, `.resource-tag-picker`, `.resource-tag-chip`, `.is-destructive`, `.modal-backdrop`, `.dialog`, `.space-export-dialog`, `.space-export-body`, `.space-export-presets`, `.space-export-categories`, `.space-export-summary`, `.space-export-counts`, `.space-export-warning`, `.space-export-reference`, `.space-export-progress`, `.space-export-success`, `.calendar-view-popover`, `.dashboard-config-popover`, and `.command-palette`. Component availability depends on the active screen. Selectors are a compatibility surface; avoid relying on incidental descendants. All are styled in the bundled `src/App.css`.

`.is-destructive` marks an irreversible action inside a menu. Themes can style it using semantic text, border, surface, and hover tokens; the default treatment stays within the active neutral palette.

Current data attributes: `:root[data-theme="light|dark"]` controls color mode; `:root[data-material="solid|translucent"]` identifies window material. Other rendered state attributes are `data-dashboard-grid`, `data-dashboard-customizing`, `data-dashboard-widget`, `data-widget-type`, `data-widget-height`, `data-calendar-date`, `data-page-number`, `data-workspace-option`, `data-tab-index`, `data-tab-drop-edge`, `data-external-drop`, `data-statistics-period`, `data-statistics-aggregation`, `data-statistics-state`, `data-statistics-date`, `data-activity-level`, `data-statistics-section`, `data-goal-enabled`, `data-goal-period`, and `data-goal-complete`. The last interaction attributes describe state and should not be used to change behavior.

### Areas and examples

- **Colors and typography:** set semantic tokens under `:root[data-theme="light"]` and `:root[data-theme="dark"]`; tune `--font-ui`, `--font-brand`, and type sizes.
- **Branding and logo:** use `branding.logo` and `layout.logo`; CSS can additionally style `.brand` and `.brand img`.
- **Wallpaper position/scaling:** declare `backgroundImage` and `layout.wallpaper`; `--app-background-image` can use a declared `url("assets/...")`.
- **Sidebar/navigation:** style `.sidebar`, `.brand`, `.nav-row`, `.space-row`, `.sidebar-footer` and adjust `--nav-height`, `--sidebar-default-width`.
- **Dashboard widgets:** style `.dashboard-grid`, `.dashboard-widget`, `.dashboard-widget-header`, `.dashboard-row`; tune the dashboard tokens above.
- **Dashboard statistics widgets:** style `.dashboard-stat-widget`, `.dashboard-stat-content`, `.dashboard-stat-value`, `.dashboard-stat-detail`, `.dashboard-stat-state`, `.dashboard-goal-progress-list`, `.dashboard-goal-progress-track`, `.dashboard-stat-chart`, `.dashboard-stat-chart-bar`, `.dashboard-stat-chart-hit`, `.dashboard-stat-heatmap`, `.dashboard-stat-heatmap-day`, and `.dashboard-recent-session-list`. The six registry types are `studyTime`, `studyStreak`, `studyGoalProgress`, `studyActivityChart`, `activityHeatmap`, and `recentStudySessions`; they share `.dashboard-widget` sizing, drag, and layout behavior. Chart bars and heatmap cells use `--statistics-bar`, `--statistics-bar-hover`, `--statistics-heatmap-0` through `--statistics-heatmap-4`, `--statistics-goal-track`, `--statistics-goal-fill`, and `--statistics-goal-complete`. `data-widget-type` identifies each type; goal rows expose `data-goal-period`, `data-goal-enabled`, and `data-goal-complete`; heatmap cells use `data-activity-level`. These are presentation hooks and do not change widget data or scope.
- **Statistics:** style `.statistics-page`, `.statistics-metric`, `.statistics-chart-bar`, `.statistics-heatmap-day`, `.statistics-space-list`, and `.statistics-session-list`; tune the `--statistics-*` tokens and `[data-activity-level="0"…"4"]` levels. Tracking disabled, empty, error, and unallocated-history notices expose `data-statistics-state` values.
- **Study goals:** style `.statistics-goals`, `.statistics-goal-list`, `.statistics-goal-progress`, and `.statistics-goal-popover`; tune `--statistics-goal-*` tokens. Goal cadence, enabled state, and completion are exposed as descriptive data attributes.
- **Workspace panes/splits/tabs:** style `.workspace-pane`, `.workspace-split`, `.workspace-divider`, `.pane-header`, `.pane-content`, `.pane-tabs`, and `.pane-tab`.
- **Markdown editor:** style `.note-editor` and `.cm-editor`; CodeMirror internal classes can change with editor updates.
- **PDF:** style `.pdf-viewer`, `.pdf-toolbar`, `.pdf-page`, `.pdf-scroll-container`.
- **Calendar and Tasks:** style `.calendar-view` / `.tasks-view` and their component classes from the bundled `src/App.css`.
- **Settings and controls:** style `.setting-group`, `.button`, `.icon-button`, form controls, `.dialog`, `.calendar-view-popover`, `.dashboard-config-popover`, and `:focus-visible` states.
- **Scrollbars:** standard CSS scrollbar selectors may be used where supported by the platform WebView; appearance can differ between WebKit and Chromium.
- **Translucency:** the app owns native material selection. `--background-opacity` and background image affect only the background layer; foreground text and controls do not inherit opacity. Dialogs and menus retain readable opaque surfaces.

CSS snippets are supported separately in Appearance. Enabled snippets load after the active theme stylesheet, so their declarations win when specificity and importance are equal. A theme stylesheet is loaded beneath those snippets. Keep theme CSS declarative: no `@import`, no external `url()`, no scripts, and no behavior changes.

## Unsupported capabilities

Theme packages cannot change application behavior, navigation, data, keyboard bindings, layout persistence, widget contents, or Space configuration. Theme CSS cannot run JavaScript, invoke native commands, access private data, or load network/filesystem resources. Native blur is a discrete platform material, not a continuous CSS blur dial; opacity affects the dedicated backdrop layer. The `scheme.json` format is optional and separate from appearance; this template intentionally omits it. Component-specific selector lists can evolve with the Theme API and are not guarantees for undocumented implementation details.

Space import exposes `.space-import-action`, `.space-import-dialog`, `.space-import-body`, `.space-import-summary`, `.space-import-roots`, and `.space-import-unresolved` as theme selectors. The dialog also uses the shared `.space-export-*` summary, warning, progress, and success selectors. Keep text and controls readable over translucent surfaces.

Library backup exposes `.library-backup-settings`, `.library-backup-limit-note`, `.library-backup-dialog`, `.library-backup-summary`, `.library-backup-restore-note`, `.library-backup-progress`, `.library-backup-destination`, and `.library-backup-footer`. The dialog reuses `.space-export-dialog`, `.space-export-body`, `.space-export-progress`, `.space-export-success`, and `.space-export-error`; preserve the shared modal spacing and readable progress labels when restyling it. Backup creation is currently available on macOS only, and restore is not implemented.

Unavailable workspace resources use the `.unavailable-resource` selector alongside `.pane-empty`.

Space creation and import use `.space-add-menu` and `.space-add-popover`. Document recovery actions use `.document-locate` and `.document-recover-root`; unavailable document rows retain `.document-row` and `.list-detail`.

## Native Updater & About Selectors

Community themes and CSS snippets can style the update modal and Settings > About controls inside `@layer community-theme` or `@layer user-css-snippets`:

- **Tokens:** `--update-progress-bg`, `--update-progress-fill`, `--update-notes-bg`, `--update-error-ink`
- **Modal selectors:** `[data-vellum="update-modal-backdrop"]`, `[data-vellum="update-modal"]`, `[data-vellum="update-modal-header"]`, `[data-vellum="update-modal-versions"]`, `[data-vellum="update-modal-notes"]`, `[data-vellum="update-modal-status"]`, `[data-vellum="update-progress-track"]`, `[data-vellum="update-progress-bar"]`, `[data-vellum="update-modal-error"]`, `[data-vellum="update-modal-actions"]`, `[data-vellum="update-later-button"]`, `[data-vellum="update-install-button"]`
- **Settings > About selectors:** `[data-vellum="settings-about"]`, `[data-vellum="about-header"]`, `[data-vellum="about-version"]`, `[data-vellum="about-updates"]`, `[data-vellum="about-auto-check"]`, `[data-vellum="about-last-checked"]`, `[data-vellum="about-update-status"]`, `[data-vellum="about-update-error"]`, `[data-vellum="about-check-updates"]`, `[data-vellum="about-open-update"]`, `[data-vellum="about-links"]`
