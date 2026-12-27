import { PendingNoteBuffer } from "./pendingNotes.ts";
import { snapshotPreparation } from "./snapshotPreparation.ts";
import type { FlushPermit } from "./snapshotPreparation.ts";
import { invoke } from "./persistenceInvoke.ts";

export type Note = { id: string; spaceId: string; title: string; content: string; updatedAt: number };
const changed = (note: Note) => { window.dispatchEvent(new CustomEvent("vellum:note-saved", { detail: note })); return note; };
export const notesRepository = {
  list: (spaceId: string) => invoke<Note[]>("list_notes", { spaceId }),
  create: (spaceId: string, title: string) => invoke<Note>("create_note", { spaceId, title }).then(changed),
  import: (spaceId: string, sourcePaths: string[]) => invoke<Note[]>("import_notes", { spaceId, sourcePaths }).then((notes) => { window.dispatchEvent(new Event("vellum:notes-reload")); return notes; }),
  save: (id: string, content: string, permit?: FlushPermit) => invoke<Note>("save_note", { id, content }, undefined, permit).then(changed),
  rename: (id: string, title: string) => invoke<Note>("rename_note", { id, title }).then(changed),
};

export const pendingNotes = new PendingNoteBuffer((id, content, permit) => notesRepository.save(id, content, permit), () => snapshotPreparation.isPreparing());
