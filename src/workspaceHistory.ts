export type WorkspaceTabViewState = {
  scrollTop: number;
  scrollLeft?: number;
  cursor?: number;
  selectionAnchor?: number;
  editorMode?: "source" | "live" | "reading";
  pdfPage?: number;
  zoom?: number;
  zoomMode?: "fit-page" | "fit-width" | "manual";
};

export type WorkspaceTab = {
  id: string;
  resourceId: string;
  unresolved?: { sourceId: string; reason: string };
  title: string;
  resourceKind: "note" | "pdf" | "document";
  viewState: WorkspaceTabViewState;
};

export type WorkspacePane = {
  kind: "pane";
  id: string;
  tabs: WorkspaceTab[];
  activeTabId: string | null;
};

export type WorkspaceSplit = {
  kind: "split";
  id: string;
  axis: "horizontal" | "vertical";
  ratio: number;
  first: WorkspaceNode;
  second: WorkspaceNode;
};

export type WorkspaceNode = WorkspacePane | WorkspaceSplit;

/** Keeps the persisted split proportions while allowing the active max path to fill each ancestor. */
export function workspaceSplitChildFlex(ratio: number, visible: boolean, maximized: boolean): string {
  return maximized && visible ? "1 1 0" : `${ratio} 1 0`;
}

export type ClosedTab = {
  kind?: "tab";
  tab: WorkspaceTab;
  paneId: string;
  index: number;
};

export type ClosedPane = {
  kind: "pane";
  pane: WorkspacePane;
  parentSplitId: string | null;
  axis: WorkspaceSplit["axis"] | null;
  ratio: number | null;
  position: "first" | "second" | null;
  siblingId: string | null;
};

export type ClosedItem = ClosedTab | ClosedPane;

export type WorkspaceHistoryState = {
  version: 1;
  root: WorkspaceNode | null;
  recentlyClosed: ClosedItem[];
};

export const MAX_RECENTLY_CLOSED = 20;

export function createEmptyPane(id: string = crypto.randomUUID()): WorkspacePane {
  return { kind: "pane", id, tabs: [], activeTabId: null };
}

export function hasPane(node: WorkspaceNode | null | undefined): node is WorkspaceNode {
  if (!node || typeof node !== "object") return false;
  if (node.kind === "pane") return typeof node.id === "string" && Array.isArray(node.tabs);
  if (node.kind === "split") return hasPane(node.first) || hasPane(node.second);
  return false;
}

export function ensureWorkspaceState<T extends WorkspaceHistoryState>(state: T): T {
  return hasPane(state.root) ? state : { ...state, root: createEmptyPane() };
}

export function mapPane(
  node: WorkspaceNode | null,
  id: string,
  fn: (value: WorkspacePane) => WorkspaceNode | null,
): WorkspaceNode | null {
  if (!node) return null;
  if (node.kind === "pane") return node.id === id ? fn(node) : node;
  const first = mapPane(node.first, id, fn);
  const second = mapPane(node.second, id, fn);
  if (!first) return second;
  if (!second) return first;
  return { ...node, first, second };
}

export function findPane(node: WorkspaceNode | null, id: string): WorkspacePane | null {
  if (!node) return null;
  if (node.kind === "pane") return node.id === id ? node : null;
  return findPane(node.first, id) ?? findPane(node.second, id);
}

export function updateTabViewState<T extends WorkspaceHistoryState>(
  state: T,
  tabId: string,
  readingState: Partial<WorkspaceTabViewState>,
): T {
  let changed = false;
  const root = updateTabById(state.root, tabId, (tab) => {
    const viewState = { ...tab.viewState, ...readingState };
    if (Object.keys(readingState).every((key) => tab.viewState[key as keyof WorkspaceTabViewState] === viewState[key as keyof WorkspaceTabViewState])) return tab;
    changed = true;
    return { ...tab, viewState };
  });
  return changed ? { ...state, root } : state;
}

function updateTabById(node: WorkspaceNode | null, tabId: string, update: (tab: WorkspaceTab) => WorkspaceTab): WorkspaceNode | null {
  if (!node) return null;
  if (node.kind === "pane") {
    const index = node.tabs.findIndex((tab) => tab.id === tabId);
    if (index < 0) return node;
    const tabs = [...node.tabs];
    tabs[index] = update(tabs[index]);
    return tabs[index] === node.tabs[index] ? node : { ...node, tabs };
  }
  const first = updateTabById(node.first, tabId, update);
  if (first !== node.first) return { ...node, first: first! };
  const second = updateTabById(node.second, tabId, update);
  return second === node.second ? node : { ...node, second: second! };
}

export function openResourceInPane<T extends WorkspaceHistoryState>(
  state: T,
  paneId: string,
  mode: "new" | "replace",
  resource: Omit<WorkspaceTab, "id">,
): T {
  const root = mapPane(state.root, paneId, (pane) => {
    if (mode === "replace") {
      const existing = pane.tabs.find((tab) => tab.resourceId === resource.resourceId && tab.resourceKind === resource.resourceKind);
      if (existing) return { ...pane, activeTabId: existing.id };
      if (pane.activeTabId) return {
        ...pane,
        tabs: pane.tabs.map((tab) => tab.id === pane.activeTabId ? { ...tab, ...resource } : tab),
      };
    }
    const tab: WorkspaceTab = { ...resource, id: crypto.randomUUID(), viewState: { ...resource.viewState } };
    return { ...pane, tabs: [...pane.tabs, tab], activeTabId: tab.id };
  });
  return root === state.root ? state : { ...state, root };
}

export function duplicateTabInPane<T extends WorkspaceHistoryState>(state: T, paneId: string, tabId: string): T {
  const root = mapPane(state.root, paneId, (pane) => {
    const source = pane.tabs.find((tab) => tab.id === tabId);
    if (!source) return pane;
    const tab = { ...source, id: crypto.randomUUID(), viewState: { ...source.viewState } };
    return { ...pane, tabs: [...pane.tabs, tab], activeTabId: tab.id };
  });
  return root === state.root ? state : { ...state, root };
}

export function removeResourceFromWorkspace<T extends WorkspaceHistoryState>(state: T, resourceId: string, kind: "note" | "document"): T {
  const matches = (tab: WorkspaceTab) => tab.resourceId === resourceId && (kind === "note" ? tab.resourceKind === "note" : tab.resourceKind !== "note");
  const prune = (node: WorkspaceNode | null): WorkspaceNode | null => {
    if (!node) return null;
    if (node.kind === "split") return { ...node, first: prune(node.first)!, second: prune(node.second)! };
    const tabs = node.tabs.filter((tab) => !matches(tab));
    const activeTabId = tabs.some((tab) => tab.id === node.activeTabId) ? node.activeTabId : tabs[0]?.id ?? null;
    return { ...node, tabs, activeTabId };
  };
  const root = prune(state.root);
  const recentlyClosed: ClosedItem[] = [];
  for (const item of state.recentlyClosed) {
    if (isClosedTab(item)) {
      if (!matches(item.tab)) recentlyClosed.push(item);
      continue;
    }
    if (isClosedPane(item)) {
      const pane = { ...item.pane, tabs: item.pane.tabs.filter((tab) => !matches(tab)) };
      if (pane.tabs.length) recentlyClosed.push({ ...item, pane });
      continue;
    }
    recentlyClosed.push(item);
  }
  return { ...state, root, recentlyClosed };
}

export function paneIds(node: WorkspaceNode | null): string[] {
  if (!node) return [];
  return node.kind === "pane" ? [node.id] : [...paneIds(node.first), ...paneIds(node.second)];
}

export function isClosedTab(entry: ClosedItem): entry is ClosedTab {
  return entry.kind !== "pane" && "tab" in entry;
}

export function isClosedPane(entry: ClosedItem): entry is ClosedPane {
  return entry.kind === "pane" && "pane" in entry;
}

export function isPaneEligible(entry: ClosedPane, available: (tab: WorkspaceTab) => boolean): boolean {
  return entry.pane.tabs.length === 0 || entry.pane.tabs.some(available);
}

export function validSplitRatio(ratio: number | null): number {
  return typeof ratio === "number" && Number.isFinite(ratio) && ratio > 0.1 && ratio < 0.9 ? ratio : 0.5;
}

export function containsNodeId(node: WorkspaceNode | null, id: string): boolean {
  if (!node) return false;
  if (node.id === id) return true;
  return node.kind === "split" ? containsNodeId(node.first, id) || containsNodeId(node.second, id) : false;
}

function wrapNode(node: WorkspaceNode, targetId: string, wrap: (target: WorkspaceNode) => WorkspaceSplit): WorkspaceNode {
  if (node.id === targetId) return wrap(node);
  if (node.kind === "pane") return node;
  const first = wrapNode(node.first, targetId, wrap);
  if (first !== node.first) return { ...node, first };
  const second = wrapNode(node.second, targetId, wrap);
  return second === node.second ? node : { ...node, second };
}

function collectIds(
  node: WorkspaceNode | null,
  nodeIds = new Set<string>(),
  tabIds = new Set<string>(),
): { nodeIds: Set<string>; tabIds: Set<string> } {
  if (!node) return { nodeIds, tabIds };
  nodeIds.add(node.id);
  if (node.kind === "pane") {
    for (const tab of node.tabs) tabIds.add(tab.id);
  } else {
    collectIds(node.first, nodeIds, tabIds);
    collectIds(node.second, nodeIds, tabIds);
  }
  return { nodeIds, tabIds };
}

function clonePaneWithUniqueIds(
  source: WorkspacePane,
  nodeIds: Set<string>,
  tabIds: Set<string>,
  available: (tab: WorkspaceTab) => boolean,
): WorkspacePane {
  const paneId = nodeIds.has(source.id) ? crypto.randomUUID() : source.id;
  nodeIds.add(paneId);
  let activeTabId: string | null = null;
  const tabs: WorkspaceTab[] = [];
  for (const tab of source.tabs) {
    if (!available(tab)) continue;
    const id = tabIds.has(tab.id) ? crypto.randomUUID() : tab.id;
    tabIds.add(id);
    if (tab.id === source.activeTabId) activeTabId = id;
    tabs.push({ ...tab, id, viewState: { ...tab.viewState } });
  }
  if (!activeTabId && tabs.length) activeTabId = tabs[0].id;
  return { kind: "pane", id: paneId, tabs, activeTabId };
}

export function closePaneInState<T extends WorkspaceHistoryState>(state: T, id: string): T {
  let closed: ClosedPane | null = null;
  const capture = (
    node: WorkspaceNode | null,
    parent: WorkspaceSplit | null = null,
    position: "first" | "second" | null = null,
  ): WorkspaceNode | null => {
    if (!node) return null;
    if (node.kind === "pane") {
      if (node.id !== id) return node;
      const snapshot: WorkspacePane = {
        ...node,
        tabs: node.tabs.map((tab) => ({ ...tab, viewState: { ...tab.viewState } })),
      };
      closed = {
        kind: "pane",
        pane: snapshot,
        parentSplitId: parent?.id ?? null,
        axis: parent?.axis ?? null,
        ratio: parent?.ratio ?? null,
        position,
        siblingId: parent ? (position === "first" ? parent.second.id : parent.first.id) : null,
      };
      return null;
    }
    const first = capture(node.first, node, "first");
    const second = capture(node.second, node, "second");
    if (!first) return second;
    if (!second) return first;
    return first === node.first && second === node.second ? node : { ...node, first, second };
  };
  const root = capture(state.root);
  if (!closed) return state;
  return ensureWorkspaceState({
    ...state,
    root,
    recentlyClosed: [closed, ...state.recentlyClosed].slice(0, MAX_RECENTLY_CLOSED),
  });
}

export function closeTabInState<T extends WorkspaceHistoryState>(state: T, id: string, tabId: string): T {
  const targetPane = findPane(state.root, id);
  if (!targetPane) return state;
  const isLastTabInPane = targetPane.tabs.length === 1 && targetPane.tabs[0].id === tabId;
  if (isLastTabInPane && paneIds(state.root).length > 1) {
    return closePaneInState(state, id);
  }
  let closed: ClosedTab | null = null;
  const root = mapPane(state.root, id, (value) => {
    const index = value.tabs.findIndex((item) => item.id === tabId);
    const tabs = value.tabs.filter((item) => {
      if (item.id === tabId) closed = { kind: "tab", tab: { ...item, viewState: { ...item.viewState } }, paneId: id, index };
      return item.id !== tabId;
    });
    if (!tabs.length) return null;
    const activeTabId = value.activeTabId === tabId ? tabs[Math.min(index, tabs.length - 1)].id : value.activeTabId;
    return { ...value, tabs, activeTabId };
  });
  return {
    ...state,
    root: hasPane(root) ? root : createEmptyPane(id),
    recentlyClosed: closed ? [closed, ...state.recentlyClosed].slice(0, MAX_RECENTLY_CLOSED) : state.recentlyClosed,
  };
}

export function restoreClosedTabAt<T extends WorkspaceHistoryState>(state: T, index: number, fallbackPaneId: string): T {
  const entry = state.recentlyClosed[index];
  if (!entry || !isClosedTab(entry)) return state;
  const paneId = findPane(state.root, entry.paneId) ? entry.paneId : fallbackPaneId;
  const targetPane = findPane(state.root, paneId);
  if (!targetPane) return state;
  const recentlyClosed = state.recentlyClosed.filter((_, itemIndex) => itemIndex !== index);
  const { tabIds } = collectIds(state.root);
  const tabId = tabIds.has(entry.tab.id) ? crypto.randomUUID() : entry.tab.id;
  const restoredTab: WorkspaceTab = { ...entry.tab, id: tabId, viewState: { ...entry.tab.viewState } };
  const tabs = [...targetPane.tabs];
  tabs.splice(Math.max(0, Math.min(entry.index, tabs.length)), 0, restoredTab);
  const root = mapPane(state.root, paneId, (value) => ({ ...value, tabs, activeTabId: restoredTab.id }));
  if (!root || !findPane(root, paneId)?.tabs.some((tab) => tab.id === restoredTab.id)) return state;
  return { ...state, root, recentlyClosed };
}

export function restoreClosedPaneAt<T extends WorkspaceHistoryState>(
  state: T,
  index: number,
  fallbackPaneId: string,
  available: (tab: WorkspaceTab) => boolean,
): T {
  const entry = state.recentlyClosed[index];
  if (!entry || !isClosedPane(entry) || !isPaneEligible(entry, available)) return state;
  const { nodeIds, tabIds } = collectIds(state.root);
  const restoredPane = clonePaneWithUniqueIds(entry.pane, nodeIds, tabIds, available);
  if (entry.pane.tabs.length > 0 && restoredPane.tabs.length === 0) return state;

  let nextRoot: WorkspaceNode;
  if (!state.root || (state.root.kind === "pane" && state.root.tabs.length === 0)) {
    nextRoot = restoredPane;
  } else {
    const targetId = entry.siblingId && containsNodeId(state.root, entry.siblingId)
      ? entry.siblingId
      : findPane(state.root, fallbackPaneId) ? fallbackPaneId : paneIds(state.root)[0];
    if (!targetId) {
      nextRoot = restoredPane;
    } else {
      const splitId = entry.parentSplitId && !nodeIds.has(entry.parentSplitId)
        ? entry.parentSplitId
        : crypto.randomUUID();
      const axis = entry.axis ?? "horizontal";
      const ratio = validSplitRatio(entry.ratio);
      const before = entry.position === "first";
      nextRoot = wrapNode(state.root, targetId, (target) => ({
        kind: "split",
        id: splitId,
        axis,
        ratio,
        first: before ? restoredPane : target,
        second: before ? target : restoredPane,
      }));
    }
  }

  if (!findPane(nextRoot, restoredPane.id)) return state;
  const recentlyClosed = state.recentlyClosed.filter((_, itemIndex) => itemIndex !== index);
  return { ...state, root: nextRoot, recentlyClosed };
}

export function reopenClosedItem<T extends WorkspaceHistoryState>(
  state: T,
  fallbackPaneId: string,
  available: (tab: WorkspaceTab) => boolean,
): T {
  const index = state.recentlyClosed.findIndex(
    (entry) => (isClosedTab(entry) && available(entry.tab)) || (isClosedPane(entry) && isPaneEligible(entry, available)),
  );
  if (index < 0) return state;
  const entry = state.recentlyClosed[index];
  return isClosedPane(entry)
    ? restoreClosedPaneAt(state, index, fallbackPaneId, available)
    : restoreClosedTabAt(state, index, fallbackPaneId);
}

export function reopenClosedPane<T extends WorkspaceHistoryState>(
  state: T,
  fallbackPaneId: string,
  available: (tab: WorkspaceTab) => boolean,
): T {
  const index = state.recentlyClosed.findIndex(
    (entry) => isClosedPane(entry) && isPaneEligible(entry, available),
  );
  if (index < 0) return state;
  return restoreClosedPaneAt(state, index, fallbackPaneId, available);
}

export type ReopenShortcutAction = "item" | "pane" | null;

export function matchesReopenShortcut(event: {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
}): ReopenShortcutAction {
  if (event.repeat || event.isComposing || event.key === "Process" || event.key === "Dead") return null;
  if (event.altKey || !(event.metaKey || event.ctrlKey) || !event.shiftKey) return null;
  const key = event.key.toLowerCase();
  if (key === "t" || event.code === "KeyT") return "item";
  if (key === "w" || event.code === "KeyW") return "pane";
  return null;
}
