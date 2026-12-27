# Global Search CSS surface

Community themes and user CSS may style the Global Search overlay with these stable selectors. Keep behavior in React; CSS is declarative only.

| Selector | Element |
| --- | --- |
| `.sidebar-search-trigger` | Search button beside the sidebar wordmark |
| `.global-search-backdrop` | Full-window backdrop |
| `.global-search` | Compact search dialog |
| `.global-search-input-row`, `.global-search-input` | Search field and its row |
| `.global-search-filters`, `.global-search-filters button.is-active` | Category controls |
| `.global-search-results` | Scrollable result list |
| `.global-search-result`, `.global-search-result.is-active` | Result and keyboard-selected result |
| `.global-search-result[data-search-kind="note"]` | Resource-specific result styling; values are `space`, `note`, `document`, `workspace`, `task`, and `event` |
| `.global-search-result-body` | Result title, owner, and excerpt |
| `.global-search-message`, `.global-search-footer` | Empty/loading/error message and shortcut hints |

The dialog uses semantic tokens including `--canvas`, `--overlay`, `--surface-hover`, `--surface-selected`, `--border-subtle`, and the text and radius tokens. Themes should preserve visible focus and readable text in translucent modes.
