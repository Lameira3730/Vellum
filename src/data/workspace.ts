import type { FlushPermit } from "./snapshotPreparation.ts";
import { invoke } from "./persistenceInvoke.ts";

export type WorkspaceLayoutRecord = {
  version: number;
  stateJson: string;
  updatedAt: number;
};

export type WorkspaceRecord = {
  id: string;
  spaceId: string;
  name: string;
  version: number;
  stateJson: string;
  createdAt: number;
  updatedAt: number;
  lastOpenedAt: number;
};

export type SaveWorkspaceStateInput = {
  version: number;
  stateJson: string;
};

export function createEmptyWorkspaceState() {
  return {
    version: 1 as const,
    root: { kind: "pane" as const, id: crypto.randomUUID(), tabs: [], activeTabId: null },
    recentlyClosed: [],
  };
}

export function createEmptyWorkspaceStateJson() {
  return JSON.stringify(createEmptyWorkspaceState());
}

export const workspaceRepository = {
  get: (spaceId: string) =>
    invoke<WorkspaceLayoutRecord | null>("get_workspace_layout", { spaceId }),
  save: (spaceId: string, version: number, stateJson: string) =>
    invoke<WorkspaceLayoutRecord>("save_workspace_layout", {
      spaceId,
      input: { version, stateJson },
    }),
  listWorkspaces: (spaceId: string) =>
    invoke<WorkspaceRecord[]>("list_workspaces", { spaceId }),
  createWorkspace: (spaceId: string, name: string) =>
    invoke<WorkspaceRecord>("create_workspace", { spaceId, name }),
  getWorkspace: (id: string) =>
    invoke<WorkspaceRecord | null>("get_workspace", { id }),
  renameWorkspace: (id: string, name: string) =>
    invoke<WorkspaceRecord>("rename_workspace", { id, name }),
  saveWorkspaceState: (id: string, input: SaveWorkspaceStateInput, permit?: FlushPermit) =>
    invoke<WorkspaceRecord>("save_workspace_state", { id, input }, undefined, permit),
  deleteWorkspace: (id: string) =>
    invoke<void>("delete_workspace", { id }),
  getLastOpenedWorkspace: (spaceId: string) =>
    invoke<WorkspaceRecord | null>("get_last_opened_workspace", { spaceId }),
  setLastOpenedWorkspace: (spaceId: string, workspaceId: string) =>
    invoke<WorkspaceRecord>("set_last_opened_workspace", { spaceId, workspaceId }),
};
