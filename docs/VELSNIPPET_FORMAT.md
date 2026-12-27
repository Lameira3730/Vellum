# `.velsnippet` Configurable CSS Snippet Format (v1)

`.velsnippet` is Vellum's portable, offline-first ZIP package format for configurable user CSS snippets.
Plain `.css` files continue to work without changes; `.velsnippet` extends them with a separate JSON manifest so snippet authors can expose typed parameters without relying on CSS comments (which Vellum disallows in user CSS snippets).

## Archive layout

A `.velsnippet` archive is a standard ZIP file containing only root-level entries:

- `manifest.json` (required) — snippet metadata, optional sections, and parameter definitions.
- `snippet.css` (required) — UTF-8 stylesheet validated under Vellum's CSS snippet rules (no comments, no `@import`, no external `url(...)`, no `javascript:` / `data:` / `expression(`).
- `preview.png` (optional) — PNG preview image (max 5 MB).
- `README.md` (optional) — documentation for authors/users.

Maximum archive size is 10 MB (16 MB unpacked, at most 16 entries). Symlinks and subdirectories are rejected.

## `manifest.json` schema

```json
{
  "formatVersion": 1,
  "id": "aqua-accent",
  "name": "Aqua Accent",
  "author": "Vellum Community",
  "version": "1.0.0",
  "description": "Customize Aqua selection gradients, borders, and hover highlights from a single accent color.",
  "stylesheet": "snippet.css",
  "preview": "preview.png",
  "sections": [
    {
      "id": "colors",
      "label": "Colors",
      "description": "Primary accent and derived Aqua gel tones."
    }
  ],
  "parameters": [
    {
      "id": "accent",
      "type": "color",
      "cssVar": "--vellum-aqua-accent",
      "label": "Accent color",
      "description": "Drives active sidebar selection, borders, and hover tints.",
      "section": "colors",
      "default": "#216ac1"
    }
  ]
}
```

### Supported parameter types

Every parameter requires `id` (`[a-zA-Z0-9_-]{1,64}`), `type`, `cssVar` (`--[a-zA-Z0-9_-]{1,62}`), `label`, and `default`, plus optional `description` and `section`:

| Type | Extra fields | Validation |
| --- | --- | --- |
| `color` | — | `#RGB`, `#RRGGBB`, or `#RRGGBBAA` HEX string |
| `number` | `min?`, `max?`, `step?`, `unit?` | Finite number within `[min, max]`, allowlisted CSS unit |
| `range` | `min`, `max`, `step`, `unit?` | Finite number with `min < max`, `step > 0`, allowlisted CSS unit |
| `boolean` | `trueValue?`, `falseValue?` | Boolean (`true` / `false`) mapped to safe CSS scalars (default `"1"` / `"0"`) |
| `select` | `options: [{ value, label }]` | Must match one of `options[].value` (safe CSS scalar) |
| `text` | `maxLength?`, `allowEmpty?` | Safe CSS scalar string without `;`, `{`, `}`, `\`, comments, or URLs |

Allowlisted CSS units for `number` and `range`: `""`, `px`, `rem`, `em`, `%`, `deg`, `ms`, `s`, `vw`, `vh`.

## Cascade & Persistence

Vellum enforces a deterministic CSS Cascade Layers (`@layer`) hierarchy:

1. **`@layer vellum-default`** — Vellum's built-in styles.
2. **`@layer community-theme`** — Active community `.veltheme` stylesheet. Any `!important` annotations in community themes are stripped at load time so themes cannot override user snippets via `!important` layer reversal.
3. **Explicit user appearance preferences** — Inline custom properties on `:root` (`--background-opacity`, `--app-background-image-blur`, wallpaper/logo layout).
4. **`@layer user-css-snippets`** — Enabled user `.css` and `.velsnippet` stylesheets, in user-configured order.

Because `user-css-snippets` is a higher-priority cascade layer than both `vellum-default` and `community-theme`, user snippets override theme and default declarations regardless of selector specificity.

- User-customized parameter values are persisted separately in SQLite (`appearance.css-snippets`), never by rewriting the `.velsnippet` archive.
- When a snippet is enabled, Vellum injects `snippet.css` followed by a generated `:root, :root[data-theme] { --var: value; }` block containing only validated values for declared parameters.
- When a snippet is disabled, neither its stylesheet nor its parameter overrides are applied.
- Exporting a snippet can optionally bake the user's current values into the exported archive's `manifest.json` defaults.
