import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Bold, Check, ChevronRight, Clipboard, Code2, Copy, FileCode2, Heading, Highlighter, ImagePlus, Italic, Link2, List, ListChecks, ListOrdered, Maximize2, Minus, Palette, Pencil, Quote, Scissors, Strikethrough, Table2, Trash2, Type, Underline, FilePlus2, Sigma } from "lucide-react";
import { currentPlatform } from "./platform";
import { textColors, type FormattingState } from "./data/editorFormatting";

export type NoteMenuKind = "selection" | "empty" | "image";
export type NoteMenuAction = string;
type Submenu = "style" | "color" | "heading" | null;

export default function NoteContextMenu({ kind, x, y, formatting, onAction, onClose }: { kind: NoteMenuKind; x: number; y: number; formatting: FormattingState; onAction: (action: NoteMenuAction) => void; onClose: (restoreFocus: boolean) => void }) {
  const [submenu, setSubmenu] = useState<Submenu>(null);
  const root = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const modifier = currentPlatform() === "macos" ? "⌘" : "Ctrl+";

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    element.style.left = `${Math.max(8, Math.min(x, window.innerWidth - element.offsetWidth - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(y, window.innerHeight - element.offsetHeight - 8))}px`;
  }, [x, y, submenu]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => root.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus());
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) onCloseRef.current(true); };
    document.addEventListener("pointerdown", outside, true);
    return () => { cancelAnimationFrame(frame); document.removeEventListener("pointerdown", outside, true); };
  }, [submenu]);

  const item = (label: string, action: string, Icon: typeof Bold, shortcut?: string, checked = false) => <button type="button" role="menuitem" key={action} className={checked ? "is-active" : undefined} onClick={() => onAction(action)}><Icon size={15} strokeWidth={1.8} aria-hidden="true" /><span>{label}</span>{checked && <Check size={13} aria-hidden="true" />}{shortcut && <kbd>{shortcut}</kbd>}</button>;
  const nested = (label: string, name: Exclude<Submenu, null>, Icon: typeof Bold) => <button type="button" role="menuitem" data-submenu={name} onClick={() => setSubmenu(name)}><Icon size={15} strokeWidth={1.8} aria-hidden="true" /><span>{label}</span><ChevronRight size={13} aria-hidden="true" /></button>;
  const separator = <div className="note-context-separator" role="separator" />;
  const headings = Array.from({ length: 6 }, (_, index) => item(`Heading ${index + 1}`, `heading:${index + 1}`, Heading, undefined, formatting.heading === index + 1));

  const handleKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") { event.preventDefault(); onClose(true); return; }
    if (event.key === "ArrowLeft" && submenu) { event.preventDefault(); setSubmenu(null); return; }
    if (event.key === "ArrowRight") {
      const selected = document.activeElement as HTMLElement | null;
      const next = selected?.dataset.submenu as Submenu;
      if (next) { event.preventDefault(); setSubmenu(next); }
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus();
  };

  return <div ref={root} className="note-context-menu" data-menu-kind={kind} data-submenu={submenu ?? undefined} role="menu" aria-label="Note actions" style={{ left: x, top: y }} onKeyDown={handleKey} onContextMenu={(event) => event.preventDefault()}>
    {submenu ? <>
      <button type="button" role="menuitem" className="note-context-back" onClick={() => setSubmenu(null)}><ArrowLeft size={15} /><span>{submenu === "style" ? "Text style / size" : submenu === "color" ? "Text color" : "Heading"}</span></button>
      {separator}
      {submenu === "style" && <>{item("Normal text", "heading:0", Type, undefined, formatting.heading === 0)}{headings}{separator}{item("Default size", "size:default", Type, undefined, formatting.size === null)}{item("Small inline text", "small", Type, undefined, formatting.size === "small")}{item("Large inline text", "large", Type, undefined, formatting.size === "large")}</>}
      {submenu === "heading" && <>{item("Normal text", "heading:0", Type, undefined, formatting.heading === 0)}{headings}</>}
      {submenu === "color" && <>{item("Default", "color:default", Check, undefined, formatting.color === null)}{textColors.map((color) => item(color[0].toUpperCase() + color.slice(1), `color:${color}`, Palette, undefined, formatting.color === color))}</>}
    </> : kind === "selection" ? <>
      <div className="note-context-icon-row" role="group" aria-label="Format selection">
        {[["Bold", "bold", Bold], ["Italic", "italic", Italic], ["Underline", "underline", Underline], ["Strikethrough", "strike", Strikethrough], ["Inline code", "code", Code2], ["Highlight", "highlight", Highlighter]].map(([label, action, Icon]) => <button key={action as string} type="button" role="menuitem" className={formatting[action as keyof FormattingState] === true ? "is-active" : formatting[action as keyof FormattingState] === "mixed" ? "is-mixed" : undefined} aria-pressed={formatting[action as keyof FormattingState] === "mixed" ? "mixed" : formatting[action as keyof FormattingState] === true} title={`${label}${action === "bold" ? ` (${modifier}B)` : action === "italic" ? ` (${modifier}I)` : ""}`} aria-label={label as string} onClick={() => onAction(action as string)}><Icon size={16} strokeWidth={1.8} aria-hidden="true" /></button>)}
      </div>
      {separator}
      {nested("Text style / size", "style", Type)}
      {nested("Text color", "color", Palette)}
      {item("Reset to default", "reset-default", Type)}
      {item("Clear formatting", "clear-formatting", Type)}
      {separator}
      {item("Add or edit link", "external-link", Link2, `${modifier}K`)}
      {item("Link to another note", "note-link", Link2)}
      {item("Insert template…", "insert-template", FilePlus2)}
      {item("Insert equation", "insert-equation", Sigma)}
      {item("Insert inline equation", "insert-inline-equation", Sigma)}
      {separator}
      {item("Cut", "cut", Scissors, `${modifier}X`)}
      {item("Copy", "copy", Copy, `${modifier}C`)}
      {item("Paste", "paste", Clipboard, `${modifier}V`)}
    </> : kind === "image" ? <>
      {item("Open full size", "image-open", Maximize2)}
      {item("Resize", "image-resize", ImagePlus)}
      {item("Edit alt text", "image-alt", Pencil)}
      {item("Replace image", "image-replace", ImagePlus)}
      {separator}
      {item("Copy image", "image-copy", Copy)}
      {item("Remove image", "image-remove", Trash2)}
    </> : <>
      {item("Insert image", "insert-image", ImagePlus)}
      {item("Insert external link", "external-link", Link2)}
      {item("Link to another note", "note-link", Link2)}
      {item("Insert template…", "insert-template", FilePlus2)}
      {separator}
      {nested("Heading", "heading", Heading)}
      {item("Bullet list", "bullet", List)}
      {item("Numbered list", "number", ListOrdered)}
      {item("Checklist", "checklist", ListChecks)}
      {item("Blockquote", "quote", Quote)}
      {item("Code block", "code-block", FileCode2)}
      {item("Insert equation", "insert-equation", Sigma)}
      {item("Insert inline equation", "insert-inline-equation", Sigma)}
      {item("Table", "table", Table2)}
      {item("Horizontal divider", "divider", Minus)}
      {separator}
      {item("Paste", "paste", Clipboard, `${modifier}V`)}
    </>}
  </div>;
}
