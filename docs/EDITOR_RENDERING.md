# Markdown rendering

Note files remain ordinary Markdown. Live Preview and Reading Mode replace valid `$...$` and `$$...$$` expressions with local KaTeX output. Source Mode keeps the source editable. Code blocks remain fenced Markdown; language changes update only the opening fence through a CodeMirror transaction. No code is executed.

CodeMirror language grammars are loaded only when the matching fenced language is parsed. The common language picker includes Rust, Python, Java, JavaScript, TypeScript, C, C++, C#, SQL, HTML, CSS, JSON, Bash, and YAML. Unknown fence labels remain plain text.

Editor settings persist code font family and size, line-number visibility, and code wrapping alongside existing editor preferences. Themes and community CSS can style these stable selectors and tokens:

- `.cm-equation`, `.cm-equation.is-inline`, `.cm-equation.is-display`, `.cm-equation.is-invalid`
- `.cm-code-block`, `.cm-code-controls`, `.cm-code-language`, `.cm-code-copy`, `.cm-code-line`
- `.cm-source-code-block`
- `--equation-ink`, `--equation-inline-surface`
- `--code-block-surface`, `--code-block-border`, `--code-block-ink`
- `--code-keyword`, `--code-type`, `--code-string`, `--code-number`, `--code-comment`, `--code-operator`
- `--note-code-font-family`, `--note-code-font-size`
