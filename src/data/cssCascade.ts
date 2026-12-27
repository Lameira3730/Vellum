export const CASCADE_LAYER_ORDER = "@layer vellum-default, community-theme, user-css-snippets;";

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[a-zA-Z0-9_-]/.test(ch);
}

function isWhitespace(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function scanString(css: string, start: number): number {
  const quote = css[start];
  let i = start + 1;
  while (i < css.length) {
    if (css[i] === "\\" && i + 1 < css.length) {
      i += 2;
      continue;
    }
    if (css[i] === quote) {
      return i + 1;
    }
    i++;
  }
  return i;
}

function scanComment(css: string, start: number): number {
  const end = css.indexOf("*/", start + 2);
  return end === -1 ? css.length : end + 2;
}

/**
 * Strips `!important` annotations outside of string literals and comments
 * so community themes cannot override user CSS snippets via `!important`.
 */
export function stripCssImportant(css: string): string {
  let out = "";
  let i = 0;
  while (i < css.length) {
    const ch = css[i];
    if (ch === "'" || ch === '"') {
      const next = scanString(css, i);
      out += css.slice(i, next);
      i = next;
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      const next = scanComment(css, i);
      out += css.slice(i, next);
      i = next;
      continue;
    }
    if (ch === "!") {
      let cursor = i + 1;
      while (cursor < css.length) {
        if (isWhitespace(css[cursor])) {
          cursor++;
        } else if (css[cursor] === "/" && css[cursor + 1] === "*") {
          cursor = scanComment(css, cursor);
        } else {
          break;
        }
      }
      if (
        css.slice(cursor, cursor + 9).toLowerCase() === "important" &&
        !isIdentChar(css[cursor + 9])
      ) {
        i = cursor + 9;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Rewrites relative `url(...)` references outside strings and comments using
 * a proper CSS scanner so `<style>`-injected theme layers resolve local assets.
 */
export function rewriteCssUrls(css: string, resolveUrl: (rawPath: string) => string): string {
  let out = "";
  let i = 0;
  while (i < css.length) {
    const ch = css[i];
    if (ch === "'" || ch === '"') {
      const next = scanString(css, i);
      out += css.slice(i, next);
      i = next;
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      const next = scanComment(css, i);
      out += css.slice(i, next);
      i = next;
      continue;
    }
    if (
      (ch === "u" || ch === "U") &&
      css.slice(i, i + 3).toLowerCase() === "url" &&
      !isIdentChar(css[i - 1])
    ) {
      let cursor = i + 3;
      while (isWhitespace(css[cursor])) cursor++;
      if (css[cursor] === "(") {
        cursor++;
        while (isWhitespace(css[cursor])) cursor++;
        let rawPath = "";
        let valid = false;
        if (css[cursor] === "'" || css[cursor] === '"') {
          const quoteEnd = scanString(css, cursor);
          rawPath = css.slice(cursor + 1, quoteEnd - 1);
          cursor = quoteEnd;
          while (isWhitespace(css[cursor])) cursor++;
          if (css[cursor] === ")") {
            cursor++;
            valid = true;
          }
        } else {
          const pathStart = cursor;
          while (cursor < css.length && css[cursor] !== ")" && css[cursor] !== "\n") {
            cursor++;
          }
          if (css[cursor] === ")") {
            rawPath = css.slice(pathStart, cursor).trim();
            cursor++;
            valid = true;
          }
        }
        if (valid) {
          out += `url(${JSON.stringify(resolveUrl(rawPath))})`;
          i = cursor;
          continue;
        }
      }
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Wraps stylesheet rules inside a named CSS Cascade Layer, stripping any leading
 * `@charset` at-rule (which is only valid at byte 0 of a standalone stylesheet).
 */
export function wrapInCascadeLayer(
  layer: "community-theme" | "user-css-snippets",
  css: string,
): string {
  const trimmed = css.trim();
  if (!trimmed) return "";
  let body = trimmed;
  if (body.slice(0, 8).toLowerCase() === "@charset") {
    const semi = body.indexOf(";");
    if (semi !== -1) body = body.slice(semi + 1).trimStart();
  }
  return `${CASCADE_LAYER_ORDER}\n@layer ${layer} {\n${body}\n}`;
}
