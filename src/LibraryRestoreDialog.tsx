import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "./data/persistenceInvoke.ts";
import { snapshotPreparation } from "./data/snapshotPreparation";
import type { Platform } from "./platform";
import { OverlayPortal } from "./OverlayPortal";

type ValidationReport = {
  inspection: {
    archiveId: string;
    createdAt: string;
    completeness: string;
    omissions: unknown[];
    resourceCounts: {
      spaces: number;
      collections: number;
      notes: number;
      documents: number;
      workspaces: number;
      dashboards: number;
      tasks: number;
      calendarEvents: number;
      studySessions: number;
      studySessionSegments: number;
      studyGoals: number;
      unresolvedExternalReferences: number;
    };
  };
  filesVerified: number;
  bytesVerified: number;
};
type RestoreResult = { sidebar: { open: boolean; width: number } | null };

export default function LibraryRestoreDialog({ platform, close }: { platform: Platform; close: () => void }) {
  const [archivePath, setArchivePath] = useState<string | null>(null);
  const [report, setReport] = useState<ValidationReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [replaceConfirmed, setReplaceConfirmed] = useState(false);

  const choose = async () => {
    setError(null);
    setReport(null);
    try {
      const selected = await open({ multiple: false, directory: false, title: "Select a Vellum backup", filters: [{ name: "Vellum backup", extensions: ["velbackup"] }] });
      if (typeof selected !== "string") return;
      setBusy(true);
      const validated = await invoke<ValidationReport>("validate_library_backup", { archivePath: selected });
      setArchivePath(selected);
      setReport(validated);
      setReplaceConfirmed(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    if (!archivePath || !report || busy) return;
    setBusy(true);
    setError(null);
    setStatus("Preparing the replacement library. Vellum will restart when it is ready.");
    let activated = false;
    try {
      await snapshotPreparation.prepare(async () => {
        const restored = await invoke<RestoreResult>("restore_library_backup", { archivePath });
        activated = true;
        if (restored.sidebar) {
          localStorage.setItem("vellum.sidebar.open", String(restored.sidebar.open));
          localStorage.setItem("vellum.sidebar.width", String(Math.max(176, Math.min(320, restored.sidebar.width))));
        } else {
          localStorage.removeItem("vellum.sidebar.open");
          localStorage.removeItem("vellum.sidebar.width");
        }
        await invoke("restart_after_library_restore");
      });
    } catch (reason) {
      if (activated) {
        window.location.reload();
        return;
      }
      setError(reason instanceof Error ? reason.message : String(reason));
      setStatus(null);
      setBusy(false);
    }
  };

  const counts = report?.inspection.resourceCounts;
  return <OverlayPortal className="modal-backdrop" dismiss={() => { if (!busy) close(); }} dismissOnBackdrop>
    <section className="dialog library-restore-dialog" role="dialog" aria-modal="true" aria-labelledby="restore-backup-title">
      <header><h2 id="restore-backup-title">Restore library backup</h2><button className="icon-button" disabled={busy} onClick={close} aria-label="Close">×</button></header>
      {platform !== "macos" && <p className="appearance-note">Restore is currently supported on macOS only. Windows restore remains disabled until its protected staging and directory replacement checks are implemented.</p>}
      <p>Choose and validate a <code>.velbackup</code> archive. Restoring replaces the current library and restarts Vellum. The existing library is retained beside it for recovery.</p>
      <div className="dialog-actions"><button className="button quiet" disabled={busy || platform !== "macos"} onClick={() => void choose()}>{busy && !report ? "Validating…" : "Choose backup…"}</button></div>
      {report && counts && <div className="restore-preflight" role="status">
        <strong>{report.inspection.completeness === "complete" ? "Complete backup validated" : "Incomplete backup validated"}</strong>
        <p>Created {report.inspection.createdAt}. Verified {report.filesVerified} archive files ({(report.bytesVerified / (1024 * 1024)).toFixed(1)} MB).</p>
        <p>{counts.spaces} Spaces · {counts.notes} notes · {counts.documents} documents · {counts.workspaces} workspaces · {counts.dashboards} dashboards · {counts.tasks} tasks · {counts.calendarEvents} events · {counts.studySessions} sessions · {counts.studyGoals} goals</p>
        {counts.unresolvedExternalReferences > 0 && <p>{counts.unresolvedExternalReferences} external document references will remain unresolved.</p>}
        {report.inspection.omissions.length > 0 && <p>{report.inspection.omissions.length} omissions are recorded in the archive.</p>}
        <p className="appearance-note">Managed notes, documents, themes, wallpaper assets, and CSS snippets will be extracted and verified. Existing files are retained in a previous-library folder.</p>
        <label className="activity-tracking-toggle"><input type="checkbox" checked={replaceConfirmed} disabled={busy} onChange={(event) => setReplaceConfirmed(event.target.checked)} /><span>I understand this replaces the current library.</span></label>
      </div>}
      {status && <p role="status">{status}</p>}
      {error && <p className="appearance-note" role="alert">Restore failed: {error}</p>}
      <div className="dialog-actions"><button className="button quiet" disabled={busy} onClick={close}>Cancel</button><button className="button" disabled={!report || !replaceConfirmed || busy || platform !== "macos"} onClick={() => void restore()}>{busy && report ? "Restoring…" : "Restore and restart"}</button></div>
    </section>
  </OverlayPortal>;
}
