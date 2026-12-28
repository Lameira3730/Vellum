import { useReducer, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { Check, FolderOpen, X } from "lucide-react";
import { libraryBackup, LibraryBackupError, type LibraryBackupProgress } from "./data/libraryBackup";
import { backupDialogReducer, backupStageLabel, initialBackupDialogState, suggestedBackupFilename } from "./data/backupDialogState";
import { spaceExportRepository } from "./data/spaceExport";
import type { Platform } from "./platform";
import { OverlayPortal } from "./OverlayPortal";

export default function LibraryBackupDialog({ platform, close }: { platform: Platform; close: () => void }) {
  const [state, dispatch] = useReducer(backupDialogReducer, initialBackupDialogState);
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [revealError, setRevealError] = useState<string | null>(null);

  const run = async (retrySnapshotId?: string, destinationOverride?: string) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      let destination = destinationOverride ?? state.destination;
      if (!destination) {
        const selected = await save({
          title: "Create library backup",
          defaultPath: suggestedBackupFilename(),
          filters: [{ name: "Vellum library backup", extensions: ["velbackup"] }],
        });
        if (!selected) return;
        destination = selected;
        if (!destination.toLowerCase().endsWith(".velbackup")) destination += ".velbackup";
      }
      dispatch({ type: "start", destination });
      const onProgress = (progress: LibraryBackupProgress) => dispatch({ type: "progress", progress });
      const result = retrySnapshotId
        ? await libraryBackup.exportSnapshot(retrySnapshotId, destination, onProgress)
        : await libraryBackup.create(destination, onProgress);
      dispatch({ type: "success", result });
    } catch (reason) {
      dispatch({
        type: "failure",
        error: reason instanceof Error ? reason.message : String(reason),
        snapshotId: reason instanceof LibraryBackupError ? reason.snapshotId : undefined,
      });
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!running.current) { await abandon(); return; }
    try { await libraryBackup.cancel(); }
    catch (reason) {
      dispatch({ type: "failure", error: reason instanceof Error ? reason.message : String(reason), snapshotId: state.retrySnapshotId ?? undefined });
    }
  };

  const abandon = async () => {
    if (running.current) return;
    if (state.retrySnapshotId) {
      try { await libraryBackup.dispose(state.retrySnapshotId); }
      catch (reason) {
        dispatch({ type: "failure", error: `Could not dispose the retained snapshot: ${reason instanceof Error ? reason.message : String(reason)}`, snapshotId: state.retrySnapshotId });
        return;
      }
    }
    close();
  };

  const reveal = async () => {
    if (!state.result) return;
    try { await spaceExportRepository.showLocation(state.result.destination); }
    catch (reason) { setRevealError(reason instanceof Error ? reason.message : String(reason)); }
  };

  const chooseRetryDestination = async () => {
    if (running.current || !state.retrySnapshotId) return;
    running.current = true;
    setBusy(true);
    try {
      const path = await save({ title: "Choose backup destination", defaultPath: state.destination ?? suggestedBackupFilename(), filters: [{ name: "Vellum library backup", extensions: ["velbackup"] }] });
      if (path) {
        running.current = false;
        setBusy(false);
        await run(state.retrySnapshotId, path.toLowerCase().endsWith(".velbackup") ? path : `${path}.velbackup`);
      }
    } catch (reason) {
      dispatch({ type: "failure", error: reason instanceof Error ? reason.message : String(reason), snapshotId: state.retrySnapshotId });
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const progress = state.progress;
  const determinate = progress !== null
    && (progress.stage === "archive-writing" || progress.stage === "verification")
    && progress.bytesTotal !== null && progress.bytesTotal > 0;
  const sizeText = (bytes: number) => bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  const title = state.status === "complete" ? "Backup complete" : "Create library backup";

  return <OverlayPortal className="modal-backdrop space-portability-backdrop backup-dialog-backdrop" dismiss={() => { if (!running.current) void abandon(); }} dismissOnBackdrop>
    <section className="dialog space-export-dialog library-backup-dialog" role="dialog" aria-modal="true" aria-labelledby="library-backup-title" onMouseDown={(event) => event.stopPropagation()}>
      <header><h2 id="library-backup-title">{title}</h2><button className="icon-button" disabled={busy} onClick={() => void abandon()} aria-label="Close backup dialog"><X size={16} /></button></header>
      {state.status === "complete" && state.result ? <>
        <div className="space-export-body"><div className="space-export-success"><div role="status"><Check size={16} /> Backup created</div><p>{state.result.destination}</p></div>{revealError && <p className="space-export-error" role="alert">{revealError}</p>}</div>
        <div className="dialog-actions library-backup-footer"><button className="button quiet" onClick={close}>Close</button><button className="button" onClick={() => void reveal()}><FolderOpen size={15} />{platform === "macos" ? "Show in Finder" : "Show in File Explorer"}</button></div>
      </> : <>
        <div className="space-export-body">
          <section className="library-backup-summary"><h3>This backup includes</h3><p>All Spaces, Markdown notes, managed documents, workspaces, tasks, calendar events, dashboards, study history, portable preferences, installed themes, and CSS snippets.</p><p>Referenced external documents are not copied automatically and remain unresolved references in the backup.</p></section>
          <p className="library-backup-restore-note">Restore is not available yet. Keep this backup file somewhere safe; it cannot currently be restored from Vellum.</p>
          {progress && <section className="space-export-progress library-backup-progress" role="status" aria-live="polite">
            <div>{backupStageLabel(progress.stage)}</div>
            {determinate ? <progress aria-label={backupStageLabel(progress.stage)} max={progress.bytesTotal!} value={Math.min(progress.bytesCompleted, progress.bytesTotal!)} /> : <progress aria-label={backupStageLabel(progress.stage)} />}
            <small>{progress.bytesTotal && determinate ? `${sizeText(progress.bytesCompleted)} of ${sizeText(progress.bytesTotal)}` : "This step may take a little while."}</small>
          </section>}
          {state.error && <p className="space-export-error" role="alert">{state.error}</p>}
          {state.destination && <p className="library-backup-destination">Destination: {state.destination}</p>}
        </div>
        <div className="dialog-actions library-backup-footer">
      {busy ? <><span className="library-backup-footer-spacer" />{state.status === "running" && <button className="button quiet" onClick={() => void cancel()}>Cancel backup</button>}</> : <>
            <button className="button quiet" onClick={() => void abandon()}>Close</button>
            {state.retrySnapshotId && <button className="button quiet" onClick={() => void chooseRetryDestination()}>Choose another location…</button>}
            <button className="button" disabled={platform !== "macos"} onClick={() => void run(state.retrySnapshotId ?? undefined)}>{state.retrySnapshotId ? "Retry backup" : "Create backup…"}</button>
          </>}
        </div>
      </>}
    </section>
  </OverlayPortal>;
}
