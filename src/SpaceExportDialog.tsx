import { useEffect, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Check, FolderOpen, X } from "lucide-react";
import type { PersistentSpace } from "./data/spaces";
import { DEFAULT_EXPORT_CATEGORIES, categoriesForPreset, defaultSpaceExportFilename, destinationError, makeSpaceExportRequest, type ExportCategories, type ExportPreset } from "./data/spaceExportConfig";
import { flushSpaceForExport, spaceExportRepository, type ReferencedDocumentPolicy, type SpaceExportPreflight, type SpaceExportProgress } from "./data/spaceExport";
import type { Platform } from "./platform";

const categoryLabels: Array<[keyof ExportCategories, string]> = [["notes", "Markdown notes"], ["documents", "Documents"], ["workspaces", "Workspace layouts"], ["tasks", "Tasks"], ["calendar", "Calendar events"], ["dashboard", "Space dashboard"], ["goals", "Study goals"], ["activity", "Study activity history"]];
const id = () => globalThis.crypto?.randomUUID?.() ?? `export-${Date.now()}-${Math.random().toString(16).slice(2)}`;

export default function SpaceExportDialog({ space, platform, close }: { space: PersistentSpace; platform: Platform; close: () => void }) {
  const [preset, setPreset] = useState<ExportPreset>("full");
  const [categories, setCategories] = useState<ExportCategories>(DEFAULT_EXPORT_CATEGORIES);
  const [policies, setPolicies] = useState<Record<string, ReferencedDocumentPolicy>>({});
  const [preflight, setPreflight] = useState<SpaceExportPreflight | null>(null);
  const [progress, setProgress] = useState<SpaceExportProgress | null>(null);
  const [destination, setDestination] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ path: string; bytes: number } | null>(null);
  const [preflighting, setPreflighting] = useState(false);
  const runGuard = useRef(false);
  const cancelRequested = useRef(false);
  const engineStarted = useRef(false);
  const exportId = useRef(id());
  const request = makeSpaceExportRequest(space.id, exportId.current, preset, categories, policies);

  useEffect(() => {
    let active = true;
    setPreflighting(true);
    void spaceExportRepository.preflight(request).then((value) => { if (active) setPreflight(value); }).catch((reason) => { if (active) setError(destinationError(reason)); }).finally(() => { if (active) setPreflighting(false); });
    return () => { active = false; };
  }, [space.id, preset, categories, policies]);

  const chooseRoot = async (documentId: string) => {
    try {
      const selected = await open({ directory: true, multiple: false, title: "Choose portable document folder" });
      if (typeof selected === "string") setPolicies((value) => ({ ...value, [documentId]: { kind: "portableReference", rootPath: selected } }));
    } catch (reason) { setError(destinationError(reason)); }
  };
  const setPolicy = (documentId: string, kind: "embed" | "exclude") => setPolicies((value) => ({ ...value, [documentId]: { kind } }));

  const submit = async () => {
    if (runGuard.current || busy) return;
    runGuard.current = true; cancelRequested.current = false; engineStarted.current = false; setBusy(true); setError(null); setProgress({ exportId: exportId.current, phase: "preflight", completedBytes: 0, totalBytes: preflight?.estimatedArchiveBytes ?? 0, message: "Choose an export destination…" });
    try {
      const picked = destination ?? await save({ defaultPath: defaultSpaceExportFilename(space.name), filters: [{ name: "Vellum Space", extensions: ["vel"] }] });
      if (!picked) { setProgress(null); return; }
      setDestination(picked);
      const checked = await spaceExportRepository.preflightDestination({ ...request, exportId: id() }, picked);
      setPreflight(checked);
      if (cancelRequested.current) return;
      const liveRequest = { ...request, exportId: exportId.current };
      setProgress({ exportId: exportId.current, phase: "staging", completedBytes: 0, totalBytes: checked.estimatedArchiveBytes, message: "Preparing Space snapshot…" });
      await flushSpaceForExport(space.id);
      if (cancelRequested.current) return;
      engineStarted.current = true;
      const exported = await spaceExportRepository.export(liveRequest, picked, setProgress, true);
      setResult({ path: exported.destination, bytes: exported.archiveBytes });
    } catch (reason) { setError(destinationError(reason)); setProgress(null); setDestination(null); }
    finally { if (cancelRequested.current && !engineStarted.current) setProgress(null); runGuard.current = false; setBusy(false); }
  };
  const cancel = async () => {
    if (!busy) { close(); return; }
    cancelRequested.current = true;
    if (engineStarted.current) try { await spaceExportRepository.cancel(exportId.current); } catch (reason) { setError(destinationError(reason)); }
  };
  const reveal = async () => {
    if (!result) return;
    try { await spaceExportRepository.showLocation(result.path); } catch (reason) { setError(destinationError(reason)); }
  };
  const updateCategory = (key: keyof ExportCategories, checked: boolean) => { setCategories((value) => ({ ...value, [key]: checked })); if (key === "activity" && checked) setError(null); };
  const sizeText = (bytes: number) => bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  const warnings = preflight?.warnings.filter((warning) => warning !== "Study activity history is excluded by default.") ?? [];
  const counts = preflight ? [["Notes", categories.notes ? preflight.notes : 0], ["Documents", categories.documents ? preflight.managedDocuments + preflight.referencedDocuments.length : 0], ["Workspaces", categories.workspaces ? preflight.workspaces : 0], ["Tasks", categories.tasks ? preflight.tasks : 0], ["Events", categories.calendar ? preflight.calendarEvents : 0], ["Goals", categories.goals ? preflight.studyGoals : 0], ["Sessions", categories.activity ? preflight.activitySessions : 0]] as const : [];

  return <div className="modal-backdrop space-portability-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) close(); }}><section className="dialog space-export-dialog" role="dialog" aria-modal="true" aria-labelledby="space-export-title" onMouseDown={(event) => event.stopPropagation()}>
    <header><h2 id="space-export-title">{result ? "Space exported" : `Export ${space.name}`}</h2><button className="icon-button" disabled={busy} onClick={close} aria-label="Close export dialog"><X size={16} /></button></header>
    {result ? <><div className="space-export-body"><div className="space-export-success"><div role="status"><Check size={16} /> Export complete · {sizeText(result.bytes)}</div><p>{result.path}</p></div></div><div className="dialog-actions"><button className="button quiet" onClick={close}>Close</button><button className="button" onClick={() => void reveal()}><FolderOpen size={15} />{platform === "macos" ? "Show in Finder" : "Show in File Explorer"}</button></div></> : <>
      <div className="space-export-body">
        <fieldset className="space-export-presets"><legend>Export type</legend><div className="space-export-segments">{(["full", "lightweight", "custom"] as const).map((value) => <label key={value}><input type="radio" name="space-export-preset" value={value} checked={preset === value} onChange={() => { setPreset(value); setCategories((current) => categoriesForPreset(value, current)); }} /><span>{value === "full" ? "Full" : value === "lightweight" ? "Lightweight" : "Custom"}</span></label>)}</div><p className="space-export-preset-description">{preset === "full" ? "Original files and all selected Space data" : preset === "lightweight" ? "Space data and references without managed binaries" : "Choose resource categories"}</p></fieldset>
        <fieldset className="space-export-categories" disabled={preset !== "custom"}><legend>Include</legend>{categoryLabels.map(([key, label]) => <label key={key} className={key === "activity" ? "space-export-private" : ""}><input type="checkbox" checked={categories[key]} disabled={preset !== "custom" || (key === "activity" && busy)} onChange={(event) => updateCategory(key, event.target.checked)} /><span>{label}{key === "activity" && <small>Private study history · excluded by default</small>}</span></label>)}</fieldset>
        {preflight?.referencedDocuments.length ? <section className="space-export-references"><h3>Referenced documents</h3>{preflight.referencedDocuments.map((document) => { const policy = policies[document.id] ?? { kind: "exclude" as const }; return <div className="space-export-reference" key={document.id}><strong>{document.title}</strong>{!document.sourceAvailable && <small className="space-export-warning">Source unavailable; embedding is disabled.</small>}<div><label><input type="radio" name={`ref-${document.id}`} checked={policy.kind === "embed"} disabled={!document.sourceAvailable || preset !== "full" || !categories.documents} onChange={() => setPolicy(document.id, "embed")} />Embed original</label><label><input type="radio" name={`ref-${document.id}`} checked={policy.kind === "portableReference"} onChange={() => void chooseRoot(document.id)} />Portable reference</label><label><input type="radio" name={`ref-${document.id}`} checked={policy.kind === "exclude"} onChange={() => setPolicy(document.id, "exclude")} />Exclude</label>{policy.kind === "portableReference" && <small>Reference root selected for this export</small>}</div></div>; })}</section> : null}
        <section className="space-export-summary" aria-live="polite"><h3>Package contents</h3>{preflighting ? <p role="status">Updating resource counts…</p> : preflight ? <><div className="space-export-counts">{counts.map(([label, count]) => <span key={label}>{label} <strong>{count}</strong></span>)}</div>{warnings.length > 0 && <ul className="space-export-warning">{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}{preflight.referencedDocuments.some((document) => !document.sourceAvailable) && <p className="space-export-warning">One or more referenced files are missing or inaccessible. Choose Exclude or preserve a portable reference.</p>}</> : <p role="status">Resource counts unavailable.</p>}</section>
        {progress && <section className="space-export-progress" role="status"><div>{progress.message}</div><progress max={Math.max(progress.totalBytes, 1)} value={Math.min(progress.completedBytes, Math.max(progress.totalBytes, 1))} /><small>{progress.phase}{progress.totalBytes > 0 ? ` · ${sizeText(progress.completedBytes)} of ${sizeText(progress.totalBytes)}` : ""}</small></section>}
        {error && <p className="space-export-error" role="alert">{error}</p>}
      </div>
      <div className="dialog-actions space-export-footer"><div className="space-export-estimate" role="group" tabIndex={0} title="Approximate; the compressed size may differ." aria-label={`Estimated archive size: ${preflighting || !preflight ? "estimating" : sizeText(preflight.estimatedArchiveBytes)}. Approximate; the compressed size may differ.`}><strong aria-hidden="true">{preflighting || !preflight ? "—" : sizeText(preflight.estimatedArchiveBytes)}</strong><small aria-hidden="true">Estimated archive size</small></div><button className="button quiet" disabled={busy} onClick={close}>Close</button>{busy ? <button className="button quiet" onClick={() => void cancel()}>Cancel export</button> : <button className="button" disabled={preflighting || !preflight} onClick={() => void submit()}>Export Space</button>}</div>
    </>}
  </section></div>;
}
