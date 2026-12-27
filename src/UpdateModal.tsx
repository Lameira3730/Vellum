import { useEffect, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { updateService, type UpdateState } from "./data/updater";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function UpdateModal() {
  const [state, setState] = useState<UpdateState>(() => updateService.getState());
  useEffect(() => updateService.subscribe(setState), []);

  if (!state.modalOpen || !state.available) return null;

  const busy = state.status === "downloading" || state.status === "installing" || state.status === "restarting";
  const failed = state.status === "failed";
  const percent = state.progress?.percent ?? null;

  return (
    <div
      className="modal-backdrop"
      data-vellum="update-modal-backdrop"
      role="presentation"
      onClick={() => { if (!busy) updateService.dismissModal(); }}
    >
      <div
        className="modal update-modal"
        data-vellum="update-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="vellum-update-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="update-modal-header" data-vellum="update-modal-header">
          <img
            src="/vellum-icon.png"
            alt="Vellum"
            className="update-modal-icon"
            width={40}
            height={40}
          />
          <div className="update-modal-heading">
            <h2 id="vellum-update-title">Update available</h2>
            <p className="update-modal-versions" data-vellum="update-modal-versions">
              Vellum {state.available.version} (current: {state.available.currentVersion})
            </p>
          </div>
        </div>

        {state.available.body && (
          <div className="update-modal-notes" data-vellum="update-modal-notes">
            <pre>{state.available.body}</pre>
          </div>
        )}

        {(busy || state.message) && !failed && (
          <div className="update-modal-status" data-vellum="update-modal-status" role="status">
            <span>{state.message ?? "Preparing update…"}</span>
            {state.status === "downloading" && (
              <div className="update-progress-track" data-vellum="update-progress-track">
                <div
                  className={`update-progress-bar${percent === null ? " is-indeterminate" : ""}`}
                  data-vellum="update-progress-bar"
                  style={percent !== null ? { width: `${percent}%` } : undefined}
                />
              </div>
            )}
            {state.status === "downloading" && state.progress && (
              <small className="update-progress-meta">
                {formatBytes(state.progress.downloaded)}
                {state.progress.total ? ` / ${formatBytes(state.progress.total)}` : ""}
              </small>
            )}
          </div>
        )}

        {failed && state.error && (
          <p className="update-modal-error" data-vellum="update-modal-error" role="alert">
            {state.error}
          </p>
        )}

        <div className="update-modal-actions" data-vellum="update-modal-actions">
          <button
            type="button"
            className="button quiet"
            data-vellum="update-later-button"
            disabled={busy}
            onClick={() => updateService.dismissModal()}
          >
            Later
          </button>
          <button
            type="button"
            className="button"
            data-vellum="update-install-button"
            disabled={busy}
            onClick={() => void updateService.installUpdate()}
          >
            {failed ? <RefreshCw size={14} /> : <Download size={14} />}
            <span>{failed ? "Retry update" : busy ? "Updating…" : "Update now"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
