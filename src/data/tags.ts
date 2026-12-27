import { invoke } from "./persistenceInvoke.ts";

export type Tag = { id: string; name: string; color: string; createdAt: number; updatedAt: number };
export type ResourceKind = "note" | "document" | "workspace";
export type ResourceTag = { resourceKind: "note" | "document"; resourceId: string; tagId: string };
export type Favorite = { resourceKind: ResourceKind; resourceId: string };

export const tagsRepository = {
  list: () => invoke<Tag[]>("list_tags"),
  assignments: () => invoke<ResourceTag[]>("list_resource_tags"),
  favorites: () => invoke<Favorite[]>("list_favorites"),
  create: (name: string, color = "#858585") => invoke<Tag>("create_tag", { name, color }),
  rename: (id: string, name: string, color: string) => invoke<Tag>("rename_tag", { id, name, color }),
  merge: (sourceId: string, targetId: string) => invoke<void>("merge_tags", { sourceId, targetId }),
  remove: (id: string) => invoke<void>("delete_tag", { id }),
  setResourceTags: (resourceKind: "note" | "document", resourceId: string, tagIds: string[]) => invoke<ResourceTag[]>("set_resource_tags", { input: { resourceKind, resourceId, tagIds } }),
  setFavorite: (resourceKind: ResourceKind, resourceId: string, favorite: boolean) => invoke<void>("set_favorite", { kind: resourceKind, id: resourceId, favorite }),
};

export type LibraryViewPreferences = { version: 1; showTags: boolean; showFavorites: boolean };
export const defaultLibraryViewPreferences: LibraryViewPreferences = { version: 1, showTags: true, showFavorites: true };
