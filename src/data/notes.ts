import { PendingNoteBuffer } from "./pendingNotes.ts";
import { snapshotPreparation } from "./snapshotPreparation.ts";
import type { FlushPermit } from "./snapshotPreparation.ts";
import { invoke } from "./persistenceInvoke.ts";
import { forgetRecentSearchResource } from "./globalSearch.ts";

export type Note = { id: string; spaceId: string; title: string; content: string; updatedAt: number };
const changed = (note: Note) => { window.dispatchEvent(new CustomEvent("vellum:note-saved", { detail: note })); return note; };
export const notesRepository = {
  list: (spaceId: string) => invoke<Note[]>("list_notes", { spaceId }),
  create: (spaceId: string, title: string) => invoke<Note>("create_note", { spaceId, title }).then(changed),
  import: (spaceId: string, sourcePaths: string[]) => invoke<Note[]>("import_notes", { spaceId, sourcePaths }).then((notes) => { window.dispatchEvent(new Event("vellum:notes-reload")); return notes; }),
  save: (id: string, content: string, permit?: FlushPermit) => invoke<Note>("save_note", { id, content }, undefined, permit).then(changed),
  rename: (id: string, title: string) => invoke<Note>("rename_note", { id, title }).then(changed),
  removeFromSpace: async (id: string, spaceId: string) => { await pendingNotes.save(id); await invoke<void>("remove_resource_from_space", { kind: "note", id, spaceId }); dispatchResourceDeleted("note", id, spaceId); },
  deleteFromLibrary: async (id: string) => { const pending = await pendingNotes.discard(id); try { await invoke<void>("delete_resource_from_library", { kind: "note", id }); } catch (error) { if (pending) pendingNotes.restore(pending); throw error; } forgetRecentSearchResource("note", id); dispatchResourceDeleted("note", id); },
};

export const pendingNotes = new PendingNoteBuffer((id, content, permit) => notesRepository.save(id, content, permit), () => snapshotPreparation.isPreparing());

function dispatchResourceDeleted(kind: "note", id: string, spaceId?: string) {
  window.dispatchEvent(new CustomEvent("vellum:resource-deleted", { detail: { kind, id, spaceId } }));
  window.dispatchEvent(new Event("vellum:notes-reload"));
  window.dispatchEvent(new Event("vellum:tags-changed"));
  window.dispatchEvent(new Event("vellum:favorites-changed"));
}
