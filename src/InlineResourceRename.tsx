import { useEffect, useRef, useState } from "react";
import { documentsRepository } from "./data/documents";
import { notesRepository } from "./data/notes";

export type RenameableResource = { id: string; title: string; kind: "note" | "document" | "pdf"; fileType?: string };

export default function InlineResourceRename({ resource, onRenamed, onCancel }: { resource: RenameableResource; onRenamed: (title: string) => void; onCancel: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(displayName(resource));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { requestAnimationFrame(() => input.current?.select()); }, []);
  const commit = async () => {
    const name = draft.trim();
    if (!name) { setError(resource.kind === "note" ? "A note title is required." : "A document name is required."); return; }
    try {
      const title = resource.kind === "note" ? (await notesRepository.rename(resource.id, name)).title : (await documentsRepository.rename(resource.id, withExtension(name, resource.fileType))).title;
      onRenamed(title);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };
  return <span className="inline-resource-rename" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()} onDragStart={(event) => event.preventDefault()}><input ref={input} value={draft} aria-label="Rename resource" onChange={(event) => setDraft(event.target.value)} onBlur={() => void commit()} onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Enter") { event.preventDefault(); void commit(); } if (event.key === "Escape") { event.preventDefault(); onCancel(); } }} />{error && <small role="alert">{error}</small>}</span>;
}
function displayName(resource: RenameableResource) { return resource.kind === "note" ? resource.title : resource.title.replace(/\.[^.]+$/, ""); }
function withExtension(name: string, fileType?: string) { return fileType && !name.toLocaleLowerCase().endsWith(`.${fileType.toLocaleLowerCase()}`) ? `${name}.${fileType}` : name; }
