import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { X } from "lucide-react";
import { spaceImportRepository, type SpaceImportInspection, type SpaceImportProgress, type SpaceImportRequest, type SpaceImportResult } from "./data/spaceExport";
import { importBlockReason, potentiallyUnresolved, resourceCounts } from "./data/spaceImportPresentation";
import type { SpaceFolder } from "./data/spaceFolders";

const newId = () => globalThis.crypto.randomUUID();
const errorText = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);
const sizeText = (bytes: number) => bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

export default function SpaceImportDialog({ archivePath, close, imported, openSpace, folders = [], initialFolderId = null }: { archivePath: string; close: () => void; imported: (spaceId: string, folderId: string | null) => Promise<void>; openSpace: (id: string) => Promise<void>; folders?: SpaceFolder[]; initialFolderId?: string | null }) {
  const [inspection, setInspection] = useState<SpaceImportInspection | null>(null);
  const [name, setName] = useState("");
  const [folderId, setFolderId] = useState(initialFolderId ?? "");
  const [roots, setRoots] = useState<Record<string, string>>({});
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<SpaceImportProgress | null>(null);
  const [result, setResult] = useState<SpaceImportResult | null>(null);
  const guard = useRef(false);
  const cancelled = useRef(false);
  const started = useRef(false);
  const importId = useRef(newId());

  useEffect(() => {
    let mounted = true;
    void spaceImportRepository.inspect({ importId: importId.current, archivePath }).then((value) => {
      if (mounted) { setInspection(value); setName(value.spaceName); }
    }).catch((reason) => { if (mounted) setError(errorText(reason)); });
    return () => { mounted = false; };
  }, [archivePath]);

  const chooseRoot = async (root: string) => {
    try {
      const selected = await open({ directory: true, multiple: false, title: "Choose portable document folder" });
      if (typeof selected === "string") setRoots((current) => ({ ...current, [root]: selected }));
    } catch (reason) { setError(errorText(reason)); }
  };
  const submit = async () => {
    if (guard.current || !inspection) return;
    guard.current = true; cancelled.current = false; started.current = false; setBusy(true); setError(null); setWarnings([]);
    // Each attempt has its own engine cancellation and commit identity.
    importId.current = newId();
    const request: SpaceImportRequest = { importId: importId.current, archivePath, newSpaceName: name.trim(), referenceRoots: roots };
    try {
      setProgress({ importId: request.importId, phase: "preflight", message: "Checking import…", completedBytes: 0, totalBytes: 0 });
      const checked = await spaceImportRepository.preflight(request);
      if (cancelled.current) return;
      setWarnings(checked.warnings);
      const blocked = importBlockReason(request.newSpaceName ?? "", checked);
      if (blocked) { setError(blocked); return; }
      started.current = true;
      const completed = await spaceImportRepository.import(request, (update) => {
        setProgress(update);
        if (cancelled.current) void spaceImportRepository.cancel(request.importId).catch((reason) => setError(errorText(reason)));
      });
      setResult(completed);
      try { await imported(completed.spaceId, folderId || null); window.dispatchEvent(new Event("vellum:notes-reload")); } catch (reason) { setError(`Space imported, but its sidebar placement could not be saved: ${errorText(reason)}`); }
    } catch (reason) { if (!cancelled.current) setError(errorText(reason)); }
    finally { guard.current = false; started.current = false; setBusy(false); setProgress(null); }
  };
  const cancel = async () => {
    if (!busy) { close(); return; }
    cancelled.current = true;
    if (started.current) try { await spaceImportRepository.cancel(importId.current); } catch (reason) { setError(errorText(reason)); }
  };
  const unresolved = inspection ? potentiallyUnresolved(inspection) : [];
  return <div className="modal-backdrop space-portability-backdrop"><section className="dialog space-export-dialog space-import-dialog" role="dialog" aria-modal="true" aria-labelledby="space-import-title">
    <header><h2 id="space-import-title">{result ? "Space imported" : "Import Space"}</h2><button className="icon-button" disabled={busy} onClick={close} aria-label="Close import dialog"><X size={16} /></button></header>
    <div className="space-export-body space-import-body">
      {result ? <section className="space-export-success" role="status"><p>Imported {result.spaceName}.</p><p>{result.unresolvedResources} unresolved resource{result.unresolvedResources === 1 ? "" : "s"}.</p></section> : inspection ? <>
        <section className="space-export-summary space-import-summary"><h3>Archive</h3><p>{inspection.spaceName} · {inspection.mode} · format {inspection.formatVersion} · {sizeText(inspection.archiveBytes)}</p><p>Archive ID: {inspection.archiveId}</p><p>{inspection.entryCount} files · {sizeText(inspection.uncompressedBytes)} uncompressed</p><p>Included categories: {inspection.includedRecords.length ? inspection.includedRecords.map((path) => path.replace(/^records\//, "").replace(/\.json$/, "")).join(", ") : "None listed"}</p><div className="space-export-counts">{resourceCounts(inspection.resources).map(([kind, count]) => <span key={kind}>{kind}: <strong>{count}</strong></span>)}</div><p>Archive inspection passed. Full validation runs during import.</p>{inspection.featureFlags.length > 0 && <p>Features: {inspection.featureFlags.join(", ")}</p>}{inspection.warnings.map((warning, index) => <p className="space-export-warning" key={index}>{warning}</p>)}</section>
        <div className="compact-form"><label htmlFor="import-space-name">Destination Space name</label><input id="import-space-name" value={name} disabled={busy} onChange={(event) => setName(event.target.value)} /></div>
        <div className="compact-form"><label htmlFor="import-space-folder">Sidebar folder</label><select id="import-space-folder" value={folderId} disabled={busy} onChange={(event) => setFolderId(event.target.value)}><option value="">Spaces root</option>{folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}</select></div>
        {inspection.referenceRoots.length > 0 && <section className="space-import-roots"><h3>Portable document folders</h3>{inspection.referenceRoots.map((root) => <div className="space-export-reference" key={root}><strong>{root}</strong><button className="button quiet" disabled={busy} onClick={() => void chooseRoot(root)}>Choose folder…</button><small>{roots[root] ?? "No folder selected"}</small></div>)}</section>}
        {unresolved.length > 0 && <section className="space-import-unresolved"><h3>Documents requiring attention</h3><p>References may remain unresolved if a folder is not selected or a file is missing. You can import and relink them later.</p><ul>{unresolved.map((resource, index) => <li key={index}>{resource.title} · {resource.availability}</li>)}</ul></section>}
        {warnings.map((warning, index) => <p className="space-export-warning" key={index}>{warning}</p>)}
      </> : !error ? <p role="status">Inspecting archive…</p> : null}
      {progress && <section className="space-export-progress" role="status"><div>{progress.message}</div>{progress.totalBytes > 0 ? <progress max={progress.totalBytes} value={Math.min(progress.completedBytes, progress.totalBytes)} /> : <progress />}<small>{progress.phase}{progress.totalBytes > 0 ? ` · ${sizeText(progress.completedBytes)} of ${sizeText(progress.totalBytes)}` : ""}</small></section>}
      {error && <p className="space-export-error" role="alert">{error}</p>}
    </div>
    <div className="dialog-actions">{busy ? <button className="button quiet" onClick={() => void cancel()}>Cancel import</button> : <><button className="button quiet" onClick={close}>Close</button>{result ? <button className="button" onClick={() => void openSpace(result.spaceId).then(close).catch((reason) => setError(errorText(reason)))}>Open Space</button> : <button className="button" disabled={!inspection || !name.trim()} onClick={() => void submit()}>Import Space</button>}</>}</div>
  </section></div>;
}
