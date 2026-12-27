# Keyboard shortcut CSS surface

These selectors are stable compatibility hooks for user CSS. Keep application behavior in React and keep visual values on semantic theme tokens.

| Selector | Purpose |
| --- | --- |
| `[data-settings-section="shortcuts"]` | Shortcuts settings section |
| `.shortcuts-toolbar` | Search field and category filter |
| `.shortcuts-list`, `.shortcut-row` | Command list and each command |
| `[data-shortcut-command]`, `[data-shortcut-category]` | Stable command and category identifiers |
| `.shortcut-record.is-recording` | Active key capture control |
| `.shortcuts-conflict` | Conflict resolution dialog |
| `[data-command-palette="true"]` | Command palette dialog |
| `.command-palette-backdrop` | Command palette backdrop |
| `.command-palette .global-search-result` | Command result row |

Command IDs are defined in `src/data/shortcuts.ts`. IDs are persisted and included in portable library backup shortcut overrides, so IDs must remain stable after release.
