# Vellum. — Engineering and Design Guidelines

## Product vision

Vellum is a lightweight, offline-first, deeply customizable desktop application for studying, academic organization, document management, and personal knowledge.

Tagline: A space for thought.

The product must prioritize simplicity, ownership, portability, performance, and usability.

## Technology stack

- Rust
- Tauri 2
- React
- TypeScript
- Vite
- SQLite
- CodeMirror 6
- PDF.js
- Zustand
- CSS custom properties
- Lucide icons

Additional dependencies must be justified before introduction.

Do not use Electron.

## Core product features

- Global Home.
- Calendar.
- Tasks.
- Document library.
- Study statistics.
- Independent Spaces.
- Space-specific Overview.
- Markdown notes.
- Integrated PDF reader.
- Recursive split-pane workspaces.
- Automatic study tracking.
- Workspace import and export.
- Deep appearance customization.
- Customizable keyboard shortcuts.

## Scope restrictions

Do not implement:

- Artificial intelligence.
- NotebookLM.
- Study agents.
- Cloud synchronization.
- Account registration.
- Authentication.
- Subscription systems.
- Telemetry.
- Gamification.
- Knowledge graphs.

Do not introduce functionality that has not been explicitly requested.

## Offline-first architecture

All core functionality must work without internet access.

No external network services should be required at runtime.

Bundle required fonts, icons, and assets locally.

User data must remain on the device.

Use Rust for filesystem operations, persistence, application services, and native integrations.

Use SQLite for structured metadata, events, tasks, document associations, and study sessions.

Store notes as real Markdown files.

Avoid unnecessary file duplication.

### Local storage and ownership

Vellum uses hybrid local storage, never a single proprietary monolithic user-data file:

- SQLite stores structured metadata, Spaces, tasks, calendar events, sessions, document associations, workspace state, and preferences.
- Notes are real Markdown files.
- PDFs, images, and attachments remain in their original binary formats.
- Portable configuration, themes, and archive manifests use JSON.
- Cache is separate and disposable.

Resolve the data root through Tauri's platform-aware APIs. Do not hardcode operating-system paths or store user data in the installation directory. Users retain ownership of every file and must not need an account, a cloud service, or an internet connection to use, export, import, or back up Vellum.

### Document storage

Documents have two explicit modes: **managed**, where Vellum imports one original file into its library, and **referenced**, where Vellum records an external file path without copying or owning that file. Use a reliable content hash (SHA-256 or equivalent) for duplicate detection. A managed document may be associated with many Spaces while retaining one physical copy. Deleting a Space removes only its association; it must not delete a document still associated elsewhere. Never delete an externally referenced original file.

Prepare settings for viewing the data root, choosing/migrating a managed library location, external volumes, storage usage, cache limits/clearing, missing-file recovery, and relinking references. Managed library moves require staged filesystem writes and transactional metadata updates.

## Design philosophy

Minimalism should reduce friction, not remove functionality.

Content first. Interface second.

The application should feel like premium native desktop software, not a website or SaaS dashboard.

Never use generic dashboard templates.

Avoid unnecessary cards, nested containers, gradients, decorative statistics, motivational messages, oversized headings, and redundant controls.

## Typography

Preserve the distinctive Vellum wordmark as a branding element.

Use a simple, readable sans-serif font for the functional interface.

Use the system font or Inter.

Use monospace fonts where appropriate for code.

Typography must remain customizable.

## Appearance

Vellum must support extensive, offline, community-shareable appearance customization. Default themes must use neutral grayscale colors.

Support light and dark themes.

Use semantic design tokens wherever visual values can be themed; avoid hardcoded component colors and other visual values.

Keep appearance themes separate from layout and behavioral preferences. Maintain documented, stable semantic CSS tokens, classes, and `data-*` selectors as a compatibility surface for community CSS. Keep visual styling separate from application behavior. User CSS overrides layer over the installed theme.

Themes may replace the in-app logo and customize background images, gradients, transparency, blur, fonts, icons, and other visual properties. Keep theme packages portable and offline, with a versioned manifest, CSS, preview, fonts, and approved local assets. Optional configuration schemes may carry dashboard layouts, sidebar settings, and view preferences. Support selective import of appearance, assets, and configuration schemes.

Theme CSS is declarative only: it must not execute JavaScript, call Tauri commands, expose private user data or resource references, or make unauthorized network or filesystem requests. Validate package paths and restrict asset references to approved local package resources. Provide preview, safe fallback, and default appearance restoration. Keep recovery controls outside theme styling so users can recover from a broken theme even when the regular interface is unusable.

Do not hardcode component colors.

Appearance configuration must support:

- Color palettes.
- Typography.
- Spacing.
- Interface density.
- Corner radii.
- Opacity.
- Background blur.
- Surface materials.
- Animation settings.

Transparency must never affect text readability.

## Geometry

Structural surfaces should remain flat and integrated.

The sidebar must not have rounded outer corners.

Main workspace panes must not appear as framed cards.

Use rounded corners selectively for buttons, inputs, selected items, menus, popovers, and dialogs.

## Application shell

Use one persistent global sidebar.

Global navigation:

- Home
- Calendar
- Tasks
- Library
- Statistics

Display user-created Spaces below the global navigation.

Place Settings at the bottom.

The sidebar must be collapsible and resizable.

## Spaces

Spaces are independent knowledge workspaces.

Every Space must have its own contextual Home with access to:

- Overview.
- Notes.
- Documents.
- Tasks.
- Calendar.

All contextual content must be scoped to the current Space.

Creating a Space should require only a name.

Spaces must support import, export, archiving, renaming, and appearance overrides.

## Workspace

Separate browsing mode from workspace mode.

Workspace mode supports multiple notes and documents using a recursive split-pane layout.

Every pane can be split left, right, above, or below.

Support:

- Draggable tabs.
- Resizable panes.
- Independent scrolling.
- Nested splits.
- Closing panes.
- Maximizing panes.
- Restoring layouts.

Each pane should have a minimal header containing the document name, contextual menu, and close action.

Use a shared continuous background.

Avoid enclosing borders, card-like panes, and large gaps.

Provide a visual split-position picker and a searchable content picker for newly created panes.

Persist the workspace arrangement independently for each Space.

### Pane-local tabs and document replacement

Each workspace pane owns its own tab collection, active tab, tab order, and per-document view state.
Do not create a global workspace tab strip. A pane persists its editor cursor/scroll state or PDF page
position with its tab state. A one-tab pane uses a minimal document header; multi-tab panes use compact,
unobtrusive tabs.

The active document name is an interactive replacement control. Its scoped content picker replaces only
the active tab's resource while preserving the pane, split tree, dimensions, other tabs, and study
session. If that resource is already open in the same pane, activate its existing tab instead. Preserve
unsaved changes before replacement.

Keep these operations distinct:

- Replace document: changes the active tab's resource.
- New tab: keeps the active tab and opens another resource in that pane.
- Split view: adds a pane to the recursive layout.

Future tab interactions include ordering, close/reopen, pane-to-pane moves, edge-drop splitting, layout
restoration, and removing a pane when its final tab closes. If that leaves no panes, show the Space Home
or a minimal empty workspace.

Reserved customizable shortcut defaults: Command/Ctrl+O replace/open, Command/Ctrl+T new tab,
Command/Ctrl+W close tab, Ctrl+Tab and Ctrl+Shift+Tab switch tabs, Command/Ctrl+Shift+T reopen,
Command/Ctrl+P quick search, plus split-right, split-below, adjacent-pane focus, and pane
maximize/restore. Check editor and operating-system conflicts before assigning handlers.

## Markdown editor

Markdown is the primary note format.

Support:

- Source Mode.
- Live Preview.
- Reading Mode.
- Wiki-links.
- Backlinks.
- Code blocks.
- Tables.
- Mathematical equations.
- Checklists.
- Attachments.
- PDF page references.

Do not use proprietary block-based storage as the primary note representation.

Keep formatting controls contextual and unobtrusive.

## Study tracking

Opening a Space automatically starts a study session.

Switching Spaces must prevent overlapping study time.

Support pause, resume, inactivity detection, sleep detection, and manual session corrections.

Persist study sessions locally.

Opening or closing workspace panes must not create additional study sessions.

## Portability

Support individual Space exports.

Provide:

- Complete portable .vel archives.
- Lightweight .vel archives.
- Open-format ZIP exports.

Use Markdown, JSON, CSV, ICS, and original documents where applicable.

Exported data must remain accessible independently of Vellum.

Never include credentials or secrets in exports.

### Portable archive contract

`.vel` is a documented, versioned ZIP archive format, not an opaque database dump. The official Space archive contract is [docs/VEL_FORMAT.md](docs/VEL_FORMAT.md). Keep the format independent of SQLite schema versions and support individual Space exports. Future complete application backups must be a distinct archive type and must not blur Space export responsibilities. Archive manifests identify archive type and format version; paths are relative, portable, and safe on macOS and Windows.

Space exports support full, lightweight, and selective modes. Full exports preserve Markdown and managed original document bytes; referenced external files are included only after explicit user selection. Use SHA-256 integrity checks and deduplication, and never write machine-specific absolute paths. Lightweight exports retain Markdown, metadata, and explicit unresolved external references. Study history is excluded by default when sharing Spaces. Keep appearance/configuration schemes and complete application backups as separate package responsibilities.

Import must validate the complete archive before extraction; reject unsupported versions, corrupt payloads, duplicate entries, path traversal, symlinks, ZIP bombs, and invalid records. Preflight configured size limits and free disk space. Stage files outside the final data root, use a persistent import journal and transactional metadata writes with rollback/recovery, preserve existing user data on interruption, and never silently overwrite a Space. Remap imported UUIDs and all declared internal references. Use the workspace resource kinds `note`, `pdf`, and `document`; widget references use versioned data declarations so community widgets do not require engine-specific code. Missing referenced files remain explicit recoverable references. See [docs/VEL_FORMAT.md](docs/VEL_FORMAT.md) for the manifest, dependency, security, and compatibility contract.

### Full application backups

The official versioned full-library `.velbackup` contract is [docs/BACKUP_FORMAT.md](docs/BACKUP_FORMAT.md). It is a distinct ZIP package and restore operation, separate from `.vel` Space archives, `.veltheme` packages, and portable configuration schemes. Include global and Space-scoped data, preferences, themes, snippets, and study history; embed external originals only after explicit selection. Never include machine-specific paths, caches, credentials, or secrets. Preserve shared resource identity and verify payload integrity.

A complete restore requires validated preflight, explicit replacement confirmation, a consistent staged generation, durable journaling and crash recovery with the existing library retained until verified success. Cross-volume changes must not be described as a single SQLite transaction. Never rely on hard-link availability for safe archive publication; fail safely if atomic no-replace publication is unavailable. This contract does not implement backup, restore, scheduling, or UI.

## Keyboard shortcuts

Keyboard-first interaction is a product requirement.

Provide a command palette and customizable shortcuts.

Detect shortcut conflicts.

Ensure keyboard accessibility throughout the application.

## Figma workflow

Use the Figma MCP server when implementing existing designs.

Inspect relevant design context before implementing visual components.

Use the Figma prototype as a visual reference.

Do not blindly copy generated code.

Preserve established design intent while improving code quality and implementation architecture.

Do not invent additional UI elements without justification.

## Engineering rules

- Keep modules focused and maintainable.
- Avoid unnecessary dependencies.
- Use strict TypeScript.
- Use typed Rust commands and error handling.
- Separate UI state from persistent application data.
- Use reusable components and semantic design tokens.
- Never grant unrestricted filesystem access to the frontend.
- Validate imported files and paths.
- Handle errors and edge cases explicitly.
- Preserve user data during migrations.
- Avoid destructive changes without explicit approval.
- Test functionality before declaring implementation complete.

## Development workflow

Implement one milestone at a time.

Before implementing a major feature, inspect the existing architecture and explain the intended changes.

Do not rewrite unrelated components.

After implementation:

- Run TypeScript checks.
- Run Rust checks.
- Run relevant tests.
- Verify visual consistency.
- Report changed files.
- Document remaining limitations.

Do not claim features are functional if they are only mocked.

**Maximum utility. Minimum interface.**

## Mandatory cross-platform support

Vellum is a cross-platform desktop application.

macOS and Windows are both first-class supported platforms from the beginning of development.

Windows support must not be treated as a future port or secondary implementation.

### Platform targets

- macOS Apple Silicon (ARM64).
- macOS Intel (x86_64).
- Windows 10 and Windows 11 (x64).

### Architecture requirements

- Maintain a single shared Rust and React codebase.
- Keep core business logic platform-independent.
- Isolate platform-specific functionality behind clearly defined interfaces.
- Use conditional compilation only where necessary.
- Prefer cross-platform Tauri APIs and Rust libraries.
- Do not introduce macOS-exclusive dependencies into shared application modules.
- All core functionality must work offline on both platforms.

### Filesystem and portability

- Use platform-independent filesystem abstractions.
- Never hardcode absolute paths.
- Never assume Unix path separators.
- Use Rust Path and PathBuf for filesystem operations.
- Resolve application data directories using Tauri's platform-aware APIs.
- Handle Unicode filenames, Windows reserved filenames, case sensitivity, and filesystem differences.
- Use relative paths inside portable Space archives.
- Ensure .vel exports created on macOS can be imported on Windows and vice versa.

### Window management

Adapt window decorations to the current operating system.

- macOS uses native-style traffic-light window controls.
- Windows uses native-style minimize, maximize, and close controls.

Do not force macOS window decorations onto Windows.

Preserve native window behavior, resizing, maximizing, snapping, fullscreen, and accessibility.

### Appearance and materials

Preserve the same Vellum visual identity across both platforms.

Support neutral grayscale themes, rounded interactive elements, customizable typography, and content-first layouts.

Native translucent materials must be implemented using platform-appropriate capabilities.

- macOS: native vibrancy and supported translucent materials.
- Windows: supported Mica, Acrylic, or equivalent native effects.

Transparency is optional and must never be required for functionality.

Provide an opaque fallback whenever a material is unsupported, disabled, or negatively affects readability or performance.

### Keyboard shortcuts

Use platform-aware keyboard shortcuts.

Map Command-based shortcuts on macOS to Control-based shortcuts on Windows where appropriate.

Display the correct shortcut labels for the current operating system.

Avoid conflicts with native operating system shortcuts and standard editor shortcuts.

All application shortcuts must be customizable.

### Native integrations

Abstract platform-specific implementations for:

- Idle detection.
- Sleep and wake detection.
- Window focus tracking.
- Native transparency.
- Notifications.
- File dialogs.
- Opening external files.
- Application menus.

Do not assume native APIs behave identically across platforms.

### Testing and distribution

Maintain compatibility with both WebKit and Chromium-based WebViews.

Configure continuous integration to build and test the application on macOS and Windows.

Target platform-specific distribution packages:

- macOS: .app and .dmg.
- Windows: .exe and/or .msi installers.

Support offline installation options where practical.

Do not claim cross-platform compatibility until builds and relevant functionality have been validated on both operating systems.

Every milestone must preserve cross-platform compatibility.

macOS and Windows must receive equal functional support.

## Visual quality gate

Before completing any UI milestone:

- Inspect the actual rendered application.
- Compare it against the approved Figma reference.
- Verify visual consistency across all screens.
- Check responsive desktop window sizes.
- Check light and dark themes.
- Check keyboard focus and interaction states.
- Fix layout regressions before adding features.

Successful compilation does not imply successful UI implementation.
