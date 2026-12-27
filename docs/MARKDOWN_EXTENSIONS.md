# Vellum Markdown inline styles

Vellum notes remain UTF-8 Markdown files. The editor uses standard Markdown for headings, lists, emphasis, links, code, images, and tables. Four optional inline styles use these literal, portable markers:

| Style | Source example |
| --- | --- |
| Underline | `{{u}}text{{/u}}` |
| Highlight | `{{mark}}text{{/mark}}` |
| Text color | `{{color:blue}}text{{/color}}` |
| Inline size | `{{size:small}}text{{/size}}` |

Colors are limited to `muted`, `red`, `orange`, `green`, `blue`, and `purple`. Sizes are limited to `small` and `large`. Markers may nest when properly paired. Unrecognized or unpaired markers remain visible source text. Markers inside fenced or inline code are never styled.

This syntax is inert text in other Markdown readers. Vellum live preview hides paired markers away from the cursor and styles only their enclosed text. Source mode always shows the original Markdown. Vellum does not evaluate arbitrary HTML, CSS, JavaScript, or marker values from note content.

## Theme compatibility

Stable selectors include `.note-context-menu`, its `data-menu-kind` and `data-submenu` attributes, `.note-context-icon-row`, `.note-menu-wiki-picker`, `.note-image-edit-popover`, and `.cm-vellum-u`, `.cm-vellum-mark`, `.cm-vellum-color-*`, and `.cm-vellum-size-*`. Theme CSS can override `--note-menu-surface`, `--note-menu-blur`, `--note-menu-width`, `--note-highlight`, and the six `--note-color-*` tokens. These selectors and tokens affect appearance only.
