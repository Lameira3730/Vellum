# Design system

## Direction

Vellum follows the approved reference as a quiet, native desktop workspace: flat integrated surfaces, one persistent sidebar, hairline separation, compact controls, and generous room for content rather than dashboard cards.

## Tokens

All component colors use semantic CSS custom properties: paper, surface, soft, ink, muted, subtle, line, overlay, and radius.

Light defaults follow the reference: paper #FAFAFA, soft surface #F5F5F5, selection #E8E8E8, ink #202020, muted #707070, and hairline #DDDDDD. Dark mode is a neutral grayscale inversion, not a colored dark theme.

The shell keeps stable `--canvas-opaque`, `--sidebar-opaque`, and `--surface-opaque` base tokens. In
translucent mode, `--background-opacity` mixes these surface colors with transparency; it never sets
opacity on a component tree. Native window material comes from platform APIs (macOS vibrancy or
Windows Acrylic/blur-behind), while CSS `backdrop-filter` is not treated as desktop blur. Dialogs and
menus retain opaque surfaces for readability. Native material choices are discrete and platform
specific; unsupported effects use the solid background.

## Community styling contract

Appearance must be highly customizable and shareable offline. Document semantic token names and stable component classes and `data-*` selectors; treat them as a compatibility surface and avoid renaming them without a migration. Keep themeable appearance in CSS, not application behavior or hardcoded inline styling. User CSS overrides layer above an installed theme.

Themes can replace the in-app logo and supply background images, gradients, transparency, blur, fonts, icons, previews, and other visual assets through a portable manifest and approved local files. Keep themes separate from dashboard, sidebar, and view configuration schemes. Never put personal content or resource references in a theme package. Theme CSS has no script, Tauri, network, or unrestricted filesystem access. Preserve an unthemed recovery route and default-theme restore action.

## Type and geometry

- Inter/system sans for functional UI.
- Lora for the Vellum wordmark only.
- 10px section labels, 11–13px metadata/body, 12px navigation, 14px section headings, 26px page headings.
- 44px main content inset, 34px navigation rows, 48px list rows, 8px control radius.

The sidebar has no rounded outer container. Rounded geometry is reserved for selected rows, controls, dialogs, and the command palette.

## Interaction

Keyboard focus is visible. Command-K or Control-K opens the command palette. The sidebar can collapse and resize; its current width and visibility are saved locally. Native traffic-light actions are resilient when running in a browser preview.

Future controls must keep the same compact, contextual character and avoid framed editor cards or generic dashboard patterns.

## Workspace headers and tabs

A one-document pane uses a minimal header with an interactive document name, contextual menu, and close
action. Selecting the name opens a compact searchable picker anchored to that header. Multiple documents
in one pane use compact labels, quiet active states, close icons, and lightweight hover backgrounds; they
must not resemble browser tabs or rounded cards. Each pane owns its tabs independently.

Shortcut labels are platform-aware: Command on macOS and Control on Windows. Future workspace shortcuts
cover open/replace, new/close/reopen tab, tab switching, quick document search, splitting, adjacent-pane
focus, and pane maximize/restore.
