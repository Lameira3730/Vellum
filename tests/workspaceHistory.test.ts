import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_RECENTLY_CLOSED,
  closePaneInState,
  closeTabInState,
  matchesReopenShortcut,
  reopenClosedItem,
  reopenClosedPane,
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
