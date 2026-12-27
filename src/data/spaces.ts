import { invoke } from "./persistenceInvoke.ts";

export type PersistentSpace = {
  id: string;
  name: string;
  archived: boolean;
  metadataJson: string;
  createdAt: number;
  updatedAt: number;
};

export type UpdateSpaceInput = {
  name?: string;
  metadataJson?: string;
};

export const spacesRepository = {
  list: (includeArchived = false) =>
    invoke<PersistentSpace[]>("list_spaces", { includeArchived }),
  create: (name: string) => invoke<PersistentSpace>("create_space", { name }),
  update: (id: string, input: UpdateSpaceInput) =>
    invoke<PersistentSpace>("update_space", { id, input }),
  archive: (id: string) => invoke<PersistentSpace>("archive_space", { id }),
  restore: (id: string) => invoke<PersistentSpace>("restore_space", { id }),
  remove: (id: string) => invoke<void>("delete_space", { id }),
  getActiveId: () => invoke<string | null>("get_active_space_id"),
  setActiveId: (id: string) => invoke<void>("set_active_space", { id }),
};
