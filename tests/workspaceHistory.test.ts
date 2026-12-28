import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_RECENTLY_CLOSED,
  closePaneInState,
  closeTabInState,
  duplicateTabInPane,
  mapPane,
  matchesReopenShortcut,
  openResourceInPane,
  removeResourceFromWorkspace,
  reopenClosedItem,
  reopenClosedPane,
  restoreClosedTabAt,
  updateTabViewState,
  type WorkspaceHistoryState,
  type WorkspacePane,
  type WorkspaceSplit,
} from "../src/workspaceHistory.ts";

const alwaysAvailable = () => true;

function createMultiTabPane(id: string): WorkspacePane {
  return {
    kind: "pane",
    id,
    activeTabId: `${id}-pdf-1`,
    tabs: [
      {
        id: `${id}-note-1`,
        resourceId: "note-a",
        title: "Lecture Notes",
        resourceKind: "note",
        viewState: { scrollTop: 120, cursor: 45 },
      },
      {
        id: `${id}-pdf-1`,
        resourceId: "pdf-a",
        title: "Chapter 1.pdf",
        resourceKind: "pdf",
        viewState: { scrollTop: 640, scrollLeft: 12, pdfPage: 4, zoom: 1.25, zoomMode: "manual" },
      },
      {
        id: `${id}-pdf-2`,
        resourceId: "pdf-b",
        title: "Slides.pdf",
        resourceKind: "pdf",
        viewState: { scrollTop: 0, pdfPage: 1, zoom: 1, zoomMode: "fit-width" },
      },
    ],
  };
}

test("closing and restoring a multi-tab pane in a split preserves tabs, order, active tab, reading state, orientation, position, and ratio", () => {
  const closedPane = createMultiTabPane("pane-left");
  const siblingPane: WorkspacePane = {
    kind: "pane",
    id: "pane-right",
    activeTabId: "right-note",
    tabs: [{ id: "right-note", resourceId: "note-b", title: "Summary", resourceKind: "note", viewState: { scrollTop: 0 } }],
  };
  const initial: WorkspaceHistoryState = {
    version: 1,
    root: {
      kind: "split",
      id: "split-main",
      axis: "vertical",
      ratio: 0.35,
      first: closedPane,
      second: siblingPane,
    },
    recentlyClosed: [],
  };

  const afterClose = closePaneInState(initial, "pane-left");
  assert.equal(afterClose.root?.kind, "pane");
  assert.equal(afterClose.root?.id, "pane-right");
  assert.equal(afterClose.recentlyClosed.length, 1);

  const restored = reopenClosedPane(afterClose, "pane-right", alwaysAvailable);
  assert.equal(restored.recentlyClosed.length, 0);
  assert.equal(restored.root?.kind, "split");

  const split = restored.root as WorkspaceSplit;
  assert.equal(split.id, "split-main");
  assert.equal(split.axis, "vertical");
  assert.equal(split.ratio, 0.35);
  assert.equal(split.first.kind, "pane");
  assert.equal(split.second.id, "pane-right");

  const restoredPane = split.first as WorkspacePane;
  assert.equal(restoredPane.id, "pane-left");
  assert.equal(restoredPane.activeTabId, "pane-left-pdf-1");
  assert.deepEqual(
    restoredPane.tabs.map((tab) => tab.id),
    ["pane-left-note-1", "pane-left-pdf-1", "pane-left-pdf-2"],
  );
  assert.deepEqual(restoredPane.tabs[1].viewState, {
    scrollTop: 640,
    scrollLeft: 12,
    pdfPage: 4,
    zoom: 1.25,
    zoomMode: "manual",
  });
});

test("reopenClosedPane skips more recent closed tabs and preserves them in history", () => {
  const initial: WorkspaceHistoryState = {
    version: 1,
    root: {
      kind: "split",
      id: "split-1",
      axis: "horizontal",
      ratio: 0.6,
      first: {
        kind: "pane",
        id: "pane-a",
        activeTabId: "tab-a1",
        tabs: [
          { id: "tab-a1", resourceId: "note-a", title: "A1", resourceKind: "note", viewState: { scrollTop: 10 } },
          { id: "tab-a2", resourceId: "note-b", title: "A2", resourceKind: "note", viewState: { scrollTop: 20 } },
        ],
      },
      second: createMultiTabPane("pane-b"),
    },
    recentlyClosed: [],
  };

  const afterPaneClose = closePaneInState(initial, "pane-b");
  const afterTabClose = closeTabInState(afterPaneClose, "pane-a", "tab-a2");
  assert.equal(afterTabClose.recentlyClosed.length, 2);

  const afterPaneRestore = reopenClosedPane(afterTabClose, "pane-a", alwaysAvailable);
  assert.equal(afterPaneRestore.recentlyClosed.length, 1);
  assert.equal(afterPaneRestore.recentlyClosed[0].kind, "tab");
  assert.equal(afterPaneRestore.root?.kind, "split");

  const split = afterPaneRestore.root as WorkspaceSplit;
  assert.equal(split.axis, "horizontal");
  assert.equal(split.ratio, 0.6);
  assert.equal(split.second.id, "pane-b");
  assert.equal((split.second as WorkspacePane).tabs.length, 3);
});

test("closing the last multi-tab pane creates an empty root pane and restoring replaces it", () => {
  const initial: WorkspaceHistoryState = {
    version: 1,
    root: createMultiTabPane("only-pane"),
    recentlyClosed: [],
  };

  const afterClose = closePaneInState(initial, "only-pane");
  assert.equal(afterClose.root?.kind, "pane");
  assert.equal((afterClose.root as WorkspacePane).tabs.length, 0);
  assert.equal(afterClose.recentlyClosed.length, 1);

  const restored = reopenClosedPane(afterClose, afterClose.root!.id, alwaysAvailable);
  assert.equal(restored.recentlyClosed.length, 0);
  assert.equal(restored.root?.kind, "pane");
  assert.equal(restored.root?.id, "only-pane");
  assert.equal((restored.root as WorkspacePane).activeTabId, "only-pane-pdf-1");
  assert.equal((restored.root as WorkspacePane).tabs.length, 3);
});

test("ineligible closed pane is not consumed from history", () => {
  const initial: WorkspaceHistoryState = {
    version: 1,
    root: {
      kind: "pane",
      id: "only-pane",
      activeTabId: "deleted-note",
      tabs: [{ id: "deleted-note", resourceId: "missing", title: "Gone", resourceKind: "note", viewState: { scrollTop: 0 } }],
    },
    recentlyClosed: [],
  };

  const afterClose = closePaneInState(initial, "only-pane");
  const unchanged = reopenClosedPane(afterClose, afterClose.root!.id, () => false);
  assert.equal(unchanged, afterClose);
  assert.equal(unchanged.recentlyClosed.length, 1);
});

test("legacy closed tab entry without kind restores via reopenClosedItem", () => {
  const state: WorkspaceHistoryState = {
    version: 1,
    root: { kind: "pane", id: "pane-1", tabs: [], activeTabId: null },
    recentlyClosed: [
      {
        tab: { id: "legacy-tab", resourceId: "pdf-1", title: "Legacy.pdf", resourceKind: "pdf", viewState: { scrollTop: 30, pdfPage: 2 } },
        paneId: "pane-1",
        index: 0,
      },
    ],
  };

  const restored = reopenClosedItem(state, "pane-1", alwaysAvailable);
  assert.equal(restored.recentlyClosed.length, 0);
  assert.equal((restored.root as WorkspacePane).activeTabId, "legacy-tab");
  assert.equal((restored.root as WorkspacePane).tabs[0].viewState.pdfPage, 2);
});

test("duplicate pane and tab IDs are regenerated on restore", () => {
  const duplicatePane = createMultiTabPane("pane-1");
  const state: WorkspaceHistoryState = {
    version: 1,
    root: duplicatePane,
    recentlyClosed: [
      {
        kind: "pane",
        pane: createMultiTabPane("pane-1"),
        parentSplitId: "split-dup",
        axis: "horizontal",
        ratio: 0.5,
        position: "second",
        siblingId: "pane-1",
      },
    ],
  };

  const restored = reopenClosedPane(state, "pane-1", alwaysAvailable);
  assert.equal(restored.root?.kind, "split");
  const split = restored.root as WorkspaceSplit;
  const second = split.second as WorkspacePane;
  assert.notEqual(second.id, "pane-1");
  assert.notEqual(second.activeTabId, "pane-1-pdf-1");
  assert.ok(second.tabs.some((tab) => tab.id === second.activeTabId));
});

test("history stays capped at MAX_RECENTLY_CLOSED", () => {
  let state: WorkspaceHistoryState = { version: 1, root: createMultiTabPane("p"), recentlyClosed: [] };
  for (let i = 0; i < MAX_RECENTLY_CLOSED + 5; i += 1) {
    state = closePaneInState(state, state.root!.id);
  }
  assert.equal(state.recentlyClosed.length, MAX_RECENTLY_CLOSED);
});

test("closing the last tab in one of two panes records a single closed pane entry and restores via both Cmd/Ctrl+Shift+W and T", () => {
  const initial: WorkspaceHistoryState = {
    version: 1,
    root: {
      kind: "split",
      id: "split-two",
      axis: "vertical",
      ratio: 0.42,
      first: {
        kind: "pane",
        id: "pane-first",
        activeTabId: "tab-first",
        tabs: [{ id: "tab-first", resourceId: "note-1", title: "Notes", resourceKind: "note", viewState: { scrollTop: 0 } }],
      },
      second: {
        kind: "pane",
        id: "pane-second",
        activeTabId: "tab-pdf-only",
        tabs: [
          {
            id: "tab-pdf-only",
            resourceId: "pdf-1",
            title: "Paper.pdf",
            resourceKind: "pdf",
            viewState: { scrollTop: 880, scrollLeft: 16, pdfPage: 7, zoom: 1.4, zoomMode: "manual" },
          },
        ],
      },
    },
    recentlyClosed: [],
  };

  const afterClose = closeTabInState(initial, "pane-second", "tab-pdf-only");
  assert.equal(afterClose.root?.kind, "pane");
  assert.equal(afterClose.root?.id, "pane-first");
  assert.equal(afterClose.recentlyClosed.length, 1);
  assert.equal(afterClose.recentlyClosed[0].kind, "pane");

  for (const restored of [
    reopenClosedPane(afterClose, "pane-first", alwaysAvailable),
    reopenClosedItem(afterClose, "pane-first", alwaysAvailable),
  ]) {
    assert.equal(restored.recentlyClosed.length, 0);
    assert.equal(restored.root?.kind, "split");
    const split = restored.root as WorkspaceSplit;
    assert.equal(split.id, "split-two");
    assert.equal(split.axis, "vertical");
    assert.equal(split.ratio, 0.42);
    assert.equal(split.first.id, "pane-first");
    const pane = split.second as WorkspacePane;
    assert.equal(pane.id, "pane-second");
    assert.equal(pane.activeTabId, "tab-pdf-only");
    assert.deepEqual(pane.tabs[0].viewState, {
      scrollTop: 880,
      scrollLeft: 16,
      pdfPage: 7,
      zoom: 1.4,
      zoomMode: "manual",
    });
  }
});

test("closing the last tab in the only pane keeps an empty pane and records a closed tab entry", () => {
  const initial: WorkspaceHistoryState = {
    version: 1,
    root: {
      kind: "pane",
      id: "only-pane",
      activeTabId: "only-tab",
      tabs: [{ id: "only-tab", resourceId: "note-1", title: "Solo", resourceKind: "note", viewState: { scrollTop: 55 } }],
    },
    recentlyClosed: [],
  };

  const afterClose = closeTabInState(initial, "only-pane", "only-tab");
  assert.equal(afterClose.root?.kind, "pane");
  assert.equal(afterClose.root?.id, "only-pane");
  assert.equal((afterClose.root as WorkspacePane).tabs.length, 0);
  assert.equal(afterClose.recentlyClosed.length, 1);
  assert.equal(afterClose.recentlyClosed[0].kind, "tab");
});

test("matchesReopenShortcut recognizes Cmd/Ctrl+Shift+T and Cmd/Ctrl+Shift+W safely", () => {
  assert.equal(matchesReopenShortcut({ key: "W", code: "KeyW", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }), "pane");
  assert.equal(matchesReopenShortcut({ key: "w", code: "KeyW", metaKey: false, ctrlKey: true, shiftKey: true, altKey: false }), "pane");
  assert.equal(matchesReopenShortcut({ key: "∑", code: "KeyW", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }), "pane");
  assert.equal(matchesReopenShortcut({ key: "T", code: "KeyT", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }), "item");
  assert.equal(matchesReopenShortcut({ key: "W", code: "KeyW", metaKey: true, ctrlKey: false, shiftKey: true, altKey: true }), null);
  assert.equal(matchesReopenShortcut({ key: "W", code: "KeyW", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false, repeat: true }), null);
  assert.equal(matchesReopenShortcut({ key: "W", code: "KeyW", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false, isComposing: true }), null);
});

test("new tabs and Duplicate Tab create distinct PDF instances with independent persisted reading state", () => {
  const initial: WorkspaceHistoryState = { version: 1, root: createMultiTabPane("pdf-pane"), recentlyClosed: [] };
  const firstResource = { resourceId: "same-pdf", title: "Paper.pdf", resourceKind: "pdf" as const, viewState: { scrollTop: 140, scrollLeft: 8, pdfPage: 3, zoom: 1.2, zoomMode: "manual" as const } };
  let state = openResourceInPane(initial, "pdf-pane", "new", firstResource);
  const first = (state.root as WorkspacePane).tabs.at(-1)!;
  state = openResourceInPane(state, "pdf-pane", "new", firstResource);
  const second = (state.root as WorkspacePane).tabs.at(-1)!;
  assert.notEqual(first.id, second.id);
  assert.equal(first.resourceId, second.resourceId);
  const normalOpen = openResourceInPane(state, "pdf-pane", "replace", firstResource);
  assert.equal((normalOpen.root as WorkspacePane).tabs.length, (state.root as WorkspacePane).tabs.length);
  assert.equal((normalOpen.root as WorkspacePane).activeTabId, first.id);

  const updatedRoot = mapPane(state.root, "pdf-pane", (pane) => ({
    ...pane,
    tabs: pane.tabs.map((tab) => tab.id === second.id ? { ...tab, viewState: { ...tab.viewState, pdfPage: 19, zoom: 1.8 } } : tab),
  }));
  state = { ...state, root: updatedRoot };
  const pane = state.root as WorkspacePane;
  assert.equal(pane.tabs.find((tab) => tab.id === first.id)?.viewState.pdfPage, 3);
  assert.equal(pane.tabs.find((tab) => tab.id === second.id)?.viewState.zoom, 1.8);

  state = duplicateTabInPane(state, "pdf-pane", first.id);
  const duplicate = (state.root as WorkspacePane).tabs.at(-1)!;
  assert.notEqual(duplicate.id, first.id);
  assert.deepEqual(duplicate.viewState, first.viewState);
  assert.deepEqual(JSON.parse(JSON.stringify(state)), state);
});

test("same PDF can be open in both panes of a split with independent reading state", () => {
  let state: WorkspaceHistoryState = {
    version: 1,
    root: { kind: "split", id: "split", axis: "horizontal", ratio: 0.5,
      first: { kind: "pane", id: "left", tabs: [], activeTabId: null },
      second: { kind: "pane", id: "right", tabs: [], activeTabId: null } },
    recentlyClosed: [],
  };
  const resource = { resourceId: "same-pdf", title: "Paper.pdf", resourceKind: "pdf" as const, viewState: { scrollTop: 0, pdfPage: 1, zoom: 1 } };
  state = openResourceInPane(state, "left", "new", resource);
  state = openResourceInPane(state, "right", "new", { ...resource, viewState: { ...resource.viewState, pdfPage: 8, zoom: 1.5 } });
  const root = state.root as WorkspaceSplit;
  assert.equal((root.first as WorkspacePane).tabs[0].resourceId, (root.second as WorkspacePane).tabs[0].resourceId);
  assert.notEqual((root.first as WorkspacePane).tabs[0].id, (root.second as WorkspacePane).tabs[0].id);
  assert.equal((root.second as WorkspacePane).tabs[0].viewState.pdfPage, 8);
});

test("PDF view state updates by tab instance and survives workspace serialization and close/reopen", () => {
  let state: WorkspaceHistoryState = {
    version: 1,
    root: { kind: "split", id: "split", axis: "horizontal", ratio: 0.5,
      first: { kind: "pane", id: "left", tabs: [], activeTabId: null },
      second: { kind: "pane", id: "right", tabs: [], activeTabId: null } },
    recentlyClosed: [],
  };
  const resource = { resourceId: "same-pdf", title: "Paper.pdf", resourceKind: "pdf" as const, viewState: { scrollTop: 0, scrollLeft: 0, pdfPage: 1, zoom: 1, zoomMode: "fit-width" as const } };
  state = openResourceInPane(state, "left", "new", resource);
  state = openResourceInPane(state, "right", "new", resource);
  const split = state.root as WorkspaceSplit;
  const first = (split.first as WorkspacePane).tabs[0];
  const second = (split.second as WorkspacePane).tabs[0];
  state = updateTabViewState(state, first.id, { pdfPage: 4, scrollTop: 812, scrollLeft: 21, zoom: 1.2, zoomMode: "manual" });
  state = updateTabViewState(state, second.id, { pdfPage: 19, scrollTop: 4830, scrollLeft: 0, zoom: 0.72, zoomMode: "fit-page" });
  const restored = JSON.parse(JSON.stringify(state)) as WorkspaceHistoryState;
  const restoredSplit = restored.root as WorkspaceSplit;
  assert.deepEqual((restoredSplit.first as WorkspacePane).tabs[0].viewState, { ...resource.viewState, pdfPage: 4, scrollTop: 812, scrollLeft: 21, zoom: 1.2, zoomMode: "manual" });
  assert.deepEqual((restoredSplit.second as WorkspacePane).tabs[0].viewState, { ...resource.viewState, pdfPage: 19, scrollTop: 4830, scrollLeft: 0, zoom: 0.72, zoomMode: "fit-page" });
  const closed = closeTabInState(restored, "left", first.id);
  const reopened = reopenClosedItem(closed, "right", alwaysAvailable);
  assert.deepEqual(((reopened.root as WorkspaceSplit).first as WorkspacePane).tabs[0].viewState, (restoredSplit.first as WorkspacePane).tabs[0].viewState);
  assert.deepEqual(((reopened.root as WorkspaceSplit).second as WorkspacePane).tabs[0].viewState, (restoredSplit.second as WorkspacePane).tabs[0].viewState);
});

test("closing and reopening one duplicate preserves it beside the other instance", () => {
  const resource = { resourceId: "same-note", title: "Notes", resourceKind: "note" as const, viewState: { scrollTop: 54, cursor: 9, selectionAnchor: 4, editorMode: "source" as const } };
  let state: WorkspaceHistoryState = { version: 1, root: { kind: "pane", id: "pane", tabs: [], activeTabId: null }, recentlyClosed: [] };
  state = openResourceInPane(state, "pane", "new", resource);
  state = openResourceInPane(state, "pane", "new", resource);
  const tabs = (state.root as WorkspacePane).tabs;
  state = closeTabInState(state, "pane", tabs[1].id);
  state = restoreClosedTabAt(state, 0, "pane");
  const restored = (state.root as WorkspacePane).tabs;
  assert.equal(restored.length, 2);
  assert.notEqual(restored[0].id, restored[1].id);
  assert.equal(restored[1].viewState.editorMode, "source");
  assert.equal(restored[1].viewState.selectionAnchor, 4);
});

test("duplicate note tabs retain separate selections, scroll axes, and editor modes", () => {
  const resource = { resourceId: "same-note", title: "Long notes", resourceKind: "note" as const, viewState: { scrollTop: 0, scrollLeft: 0, cursor: 0, selectionAnchor: 0, editorMode: "live" as const } };
  let state: WorkspaceHistoryState = { version: 1, root: { kind: "pane", id: "pane", tabs: [], activeTabId: null }, recentlyClosed: [] };
  state = openResourceInPane(state, "pane", "new", resource);
  state = openResourceInPane(state, "pane", "new", resource);
  const pane = state.root as WorkspacePane;
  const [first, second] = pane.tabs;
  state = updateTabViewState(state, first.id, { scrollTop: 1480, scrollLeft: 16, cursor: 420, selectionAnchor: 390, editorMode: "source" });
  state = updateTabViewState(state, second.id, { scrollTop: 8240, scrollLeft: 0, cursor: 1290, selectionAnchor: 1290, editorMode: "reading" });
  const restored = JSON.parse(JSON.stringify(state)) as WorkspaceHistoryState;
  const restoredTabs = (restored.root as WorkspacePane).tabs;
  assert.notDeepEqual(restoredTabs[0].viewState, restoredTabs[1].viewState);
  assert.deepEqual(restoredTabs[0].viewState, { ...resource.viewState, scrollTop: 1480, scrollLeft: 16, cursor: 420, selectionAnchor: 390, editorMode: "source" });
  assert.deepEqual(restoredTabs[1].viewState, { ...resource.viewState, scrollTop: 8240, scrollLeft: 0, cursor: 1290, selectionAnchor: 1290, editorMode: "reading" });
});

test("deleting a resource removes every open and recently closed instance", () => {
  const resource = { resourceId: "same-note", title: "Notes", resourceKind: "note" as const, viewState: { scrollTop: 0 } };
  let state: WorkspaceHistoryState = { version: 1, root: { kind: "split", id: "split", axis: "vertical", ratio: 0.5,
    first: { kind: "pane", id: "left", tabs: [], activeTabId: null },
    second: { kind: "pane", id: "right", tabs: [], activeTabId: null } }, recentlyClosed: [] };
  state = openResourceInPane(state, "left", "new", resource);
  state = openResourceInPane(state, "left", "new", resource);
  state = openResourceInPane(state, "right", "new", resource);
  const left = state.root as WorkspaceSplit;
  const closed = closeTabInState(state, "left", (left.first as WorkspacePane).tabs[0].id);
  const deleted = removeResourceFromWorkspace(closed, "same-note", "note");
  const visit = (node: WorkspaceSplit | WorkspacePane | null): WorkspacePane[] => !node ? [] : node.kind === "pane" ? [node] : [...visit(node.first), ...visit(node.second)];
  assert.equal(visit(deleted.root).flatMap((pane) => pane.tabs).length, 0);
  assert.equal(deleted.recentlyClosed.length, 0);
});
