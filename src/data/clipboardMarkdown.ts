function escapeLabel(value: string): string {
  return value.replace(/([\\[\]])/g, "\\$1").replace(/\s+/g, " ").trim();
}

function safeLink(value: string): string | null {
  try {
    const url = new URL(value, "https://vellum.invalid");
    if (!["http:", "https:", "mailto:"].includes(url.protocol)) return null;
    return value.replace(/[()\s]/g, (character) => encodeURIComponent(character));
  } catch { return null; }
}

function inlineMarkdown(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? "").replace(/\s+/g, " ");
  if (!(node instanceof Element)) return "";
  const tag = node.tagName.toLowerCase();
  const content = [...node.childNodes].map(inlineMarkdown).join("");
  if (tag === "br") return "\n";
  if (["strong", "b"].includes(tag)) return `**${content.trim()}**`;
  if (["em", "i"].includes(tag)) return `*${content.trim()}*`;
  if (["del", "s", "strike"].includes(tag)) return `~~${content.trim()}~~`;
  if (tag === "code") return `\`${content.replace(/`/g, "\\`")}\``;
  if (tag === "a") {
    const href = safeLink(node.getAttribute("href") ?? "");
    const label = escapeLabel(content);
    return href && label ? `[${label}](${href})` : content;
  }
  if (tag === "img") {
    const alt = escapeLabel(node.getAttribute("alt") ?? "");
    const src = safeLink(node.getAttribute("src") ?? "");
    return alt && src ? `![${alt}](${src})` : alt;
  }
  return content;
}

function itemInlineContent(item: Element): string {
  const segments: string[] = [];
  let inline = "";
  const flushInline = () => { if (inline.trim()) segments.push(inline.trim()); inline = ""; };
  for (const child of [...item.childNodes]) {
    if (child instanceof Element && ["ul", "ol"].includes(child.tagName.toLowerCase())) continue;
    if (child instanceof Element && ["p", "div"].includes(child.tagName.toLowerCase())) {
      flushInline();
      const block = [...child.childNodes].map(inlineMarkdown).join("").trim();
      if (block) segments.push(block);
    } else inline += inlineMarkdown(child);
  }
  flushInline();
  return segments.join("\n");
}

function renderList(list: Element, indent = ""): string {
  const ordered = list.tagName.toLowerCase() === "ol";
  const start = Math.max(1, Number(list.getAttribute("start")) || 1);
  let number = start;
  const lines: string[] = [];
  for (const item of [...list.children].filter((child) => child.tagName.toLowerCase() === "li")) {
    const marker = ordered ? `${number++}.` : "-";
    const task = item.querySelector(":scope > input[type=checkbox]");
    const taskPrefix = task ? (task.hasAttribute("checked") ? "[x] " : "[ ] ") : "";
    const body = itemInlineContent(item).replace(/\n/g, `\n${indent}${" ".repeat(marker.length + 1)}`);
    lines.push(`${indent}${marker} ${taskPrefix}${body}`.trimEnd());
    for (const child of [...item.children].filter((element) => ["ul", "ol"].includes(element.tagName.toLowerCase()))) {
      lines.push(renderList(child, `${indent}${" ".repeat(marker.length + 1)}`));
    }
  }
  return lines.join("\n");
}

function blockMarkdown(node: Node): string {
  if (!(node instanceof Element)) return node.textContent?.trim() ?? "";
  const tag = node.tagName.toLowerCase();
  if (["ul", "ol"].includes(tag)) return renderList(node);
  if (/^h[1-6]$/.test(tag)) return `${"#".repeat(Number(tag[1]))} ${[...node.childNodes].map(inlineMarkdown).join("").trim()}`;
  if (tag === "blockquote") return [...node.childNodes].map(blockMarkdown).join("\n\n").split("\n").map((line) => `> ${line}`).join("\n");
  if (tag === "pre") return `\`\`\`\n${node.textContent?.replace(/\n+$/, "") ?? ""}\n\`\`\``;
  if (["div", "section", "article", "main", "body"].includes(tag)) return [...node.childNodes].map(blockMarkdown).filter(Boolean).join("\n\n");
  return [...node.childNodes].map(inlineMarkdown).join("").trim();
}

/** Converts rich clipboard HTML to portable Markdown only when it contains a list. */
export function clipboardHtmlListsToMarkdown(html: string): string | null {
  if (!/<(?:ul|ol)\b/i.test(html)) return null;
  const parsed = new DOMParser().parseFromString(html, "text/html");
  return [...parsed.body.childNodes].map(blockMarkdown).filter(Boolean).join("\n\n");
}

/** Repairs clipboard fallbacks that put a list marker and its text on separate lines. */
export function normalizePastedMarkdownLists(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const result: string[] = [];
  let inFence = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\s*(`{3,}|~{3,})/.test(line)) { inFence = !inFence; result.push(line); continue; }
    const marker = !inFence && /^(\s*(?:[-+*]|\d+[.)]))\s*$/.exec(line);
    if (marker) {
      let next = index + 1;
      while (next < lines.length && !lines[next].trim()) next += 1;
      if (next < lines.length && !/^\s*(?:[-+*]|\d+[.)])\s*$/.test(lines[next])) {
        result.push(`${marker[1]} ${lines[next].trimStart()}`);
        index = next;
        continue;
      }
    }
    result.push(line);
  }
  return result.join("\n");
}
