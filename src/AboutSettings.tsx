import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Download, ExternalLink, RefreshCw } from "lucide-react";
import {
  RELEASES_URL,
  REPOSITORY_URL,
  updateService,
  type UpdateState,
} from "./data/updater";

function formatLastChecked(value: string | null): string {
  if (!value) return "Never";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "Unknown";
  return parsed.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export default function AboutSettings() {
  const [state, setState] = useState<UpdateState>(() => updateService.getState());
  useEffect(() => updateService.subscribe(setState), []);

  const checking = state.status === "checking";
  const busy = state.status === "downloading" || state.status === "installing" || state.status === "restarting";
  const hasUpdate = Boolean(state.available);

  const openExternal = (url: string) => {
    void openUrl(url).catch(() => {
      window.open(url, "_blank", "noopener,noreferrer");
    });
  };

  return (
    <section className="setting-group settings-about" data-vellum="settings-about">
      <div className="about-header" data-vellum="about-header">
        <img src="/vellum-icon.png" alt="Vellum" className="about-icon" width={48} height={48} />
        <div className="about-identity">
          <h2>Vellum</h2>
          <p>A space for thought.</p>
          <div className="about-version-line">
            <span className="about-meta" data-vellum="about-version">
              Version {state.currentVersion !== "0.0.0" ? state.currentVersion : "0.9.1"} · GNU GPL-3.0-only
            </span>
            <button
              type="button"
              className="button quiet about-check-updates"
              data-vellum="about-check-updates"
              disabled={checking || busy}
              onClick={() => void updateService.checkForUpdates({ manual: true })}
            >
              <RefreshCw size={13} className={checking ? "is-spinning" : undefined} />
              <span>{checking ? "Checking…" : "Check for updates"}</span>
            </button>
          </div>
        </div>
      </div>

      <div className="about-updates" data-vellum="about-updates">
        <label className="about-toggle-row" data-vellum="about-auto-check">
          <div>
            <strong>Automatically check for updates</strong>
            <small>Checks quietly on startup. Requires no account or telemetry.</small>
          </div>
          <input
            type="checkbox"
            checked={state.preferences.autoCheck}
            onChange={(event) => void updateService.setAutoCheck(event.target.checked)}
          />
        </label>

        <div className="about-update-row">
          <div>
            <strong>Updates</strong>
            <small data-vellum="about-last-checked">
              Last checked: {formatLastChecked(state.preferences.lastCheckedAt)}
            </small>
            {state.message && (
              <small className="about-status-text" data-vellum="about-update-status" role="status">
                {state.message}
              </small>
            )}
            {state.error && (
              <small className="about-error-text" data-vellum="about-update-error" role="alert">
                {state.error}
              </small>
            )}
          </div>
          <div className="theme-actions">
            {hasUpdate && (
              <button
                type="button"
                className="button"
                data-vellum="about-open-update"
                disabled={busy}
                onClick={() => updateService.openModal()}
              >
                <Download size={14} />
                <span>{busy ? "Updating…" : `Update to ${state.available?.version}`}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="about-links" data-vellum="about-links">
        <button type="button" className="button quiet" onClick={() => openExternal(REPOSITORY_URL)}>
          <ExternalLink size={14} />
          <span>GitHub repository</span>
        </button>
        <button type="button" className="button quiet" onClick={() => openExternal(RELEASES_URL)}>
          <ExternalLink size={14} />
          <span>Release notes</span>
        </button>
      </div>
    </section>
  );
}
