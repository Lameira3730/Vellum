import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, FolderOpen, RefreshCw, Trash2 } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { noteImageCache } from "./data/noteImageCache.ts";
import { formatBytes, storageRepository, type StorageReport } from "./data/storage.ts";

type Props = { openSpace: (id: string) => void };
const categories = [
  ["notes", "Notes"], ["documents", "Documents"], ["imageAttachments", "Image attachments"],
  ["themes", "Themes"], ["snippets", "Snippets"], ["database", "Database"],
  ["temporaryFiles", "Temporary files"], ["other", "Other managed data"],
] as const;

export default function StorageSettings({ openSpace }: Props) {
  const [report, setReport] = useState<StorageReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [scanProgress, setScanProgress] = useState<{ phase: string; filesScanned: number; bytesScanned: number } | null>(null);
  const [detail, setDetail] = useState<"spaces" | "review" | "previous" | null>(null);
  const imageStats = noteImageCache.stats();
  const refresh = useCallback(async () => {
    setBusy(true); setMessage(""); setScanProgress(null);
    try { setReport(await storageRepository.report()); }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { let unlisten: (() => void) | undefined; void listen<typeof scanProgress extends infer T ? Exclude<T, null> : never>("vellum:storage-scan-progress", (event) => setScanProgress(event.payload)).then((cleanup) => { unlisten = cleanup; }); return () => unlisten?.(); }, []);

  const total = report?.totalBytes ?? 0;
  const segments = useMemo(() => categories.map(([key, label]) => {
    const category = report?.[key];
    return { key, label, bytes: category?.bytes ?? 0, files: category?.files ?? 0 };
  }), [report]);
  const clearCache = async () => {
    setBusy(true); setMessage("");
    try {
      const disk = await storageRepository.clearTemporary();
      const memory = noteImageCache.clearUnused();
      setMessage(`Cleared ${formatBytes(disk + memory)} of temporary and unused cache data. Active images remain available.`);
      await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };

  return <section className="setting-group storage-settings" data-vellum="storage-settings">
    <div className="appearance-section-heading"><div><h2>Storage</h2><p>Managed library files on this device. Referenced documents are listed separately.</p></div><button className="icon-button" aria-label="Refresh storage usage" title="Refresh storage usage" disabled={busy} onClick={() => void refresh()}><RefreshCw size={15} className={busy ? "storage-spin" : ""} /></button></div>
    {message && <p className="appearance-note" role="status">{message}</p>}
    {busy && <p className="storage-progress" role="status">Scanning {scanProgress?.phase ?? "managed library"}… {scanProgress ? `${scanProgress.filesScanned} files · ${formatBytes(scanProgress.bytesScanned)}` : "Preparing scan"}</p>}
    {report && <>
      <div className="storage-overview"><div className="storage-total"><strong>{formatBytes(total)}</strong><span>used by Vellum</span></div><div className="storage-bar" role="img" aria-label={`${formatBytes(total)} total managed storage`}>
      {segments.filter((item) => item.bytes > 0).map((item) => <i key={item.key} className={`storage-segment storage-segment-${item.key}`} style={{ width: `${Math.max(0.35, item.bytes / Math.max(1, total) * 100)}%` }} title={`${item.label}: ${formatBytes(item.bytes)}`} />)}
      </div></div>
      <div className="storage-category-list">{segments.map((item) => <div className="storage-row" key={item.key}><span>{item.label}</span><span>{formatBytes(item.bytes)} <small>{item.files} {item.files === 1 ? "file" : "files"}</small></span></div>)}</div>
      <div className="storage-library-location"><span className="storage-path" title={report.libraryPath}>{report.libraryPath}</span><button className="text-action" onClick={() => void storageRepository.openLibrary().catch((error) => setMessage(String(error)))}><FolderOpen size={14} /> Open Library Folder</button></div>
      <div className="storage-actions"><button className="text-action" onClick={() => setDetail(detail === "spaces" ? null : "spaces")}>{detail === "spaces" ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Space usage</button><button className="text-action" onClick={() => setDetail(detail === "review" ? null : "review")}>{detail === "review" ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Duplicate and unused files ({report.duplicateGroups.length + report.orphans.length})</button><button className="text-action" onClick={() => setDetail(detail === "previous" ? null : "previous")}>{detail === "previous" ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Previous libraries ({report.previousLibraries.length})</button></div>
      {detail === "spaces" && <div className="storage-detail-list">{report.spaces.length === 0 ? <p className="storage-muted">No Space data yet.</p> : report.spaces.map((space) => <div className="storage-space-row" key={space.id}><button className="text-action" onClick={() => openSpace(space.id)}>{space.name}</button><span>{formatBytes(space.totalBytes)}{space.sharedBytes > 0 && <small> · {formatBytes(space.sharedBytes)} shared</small>}</span><small>Notes {formatBytes(space.notesBytes)} · Documents {formatBytes(space.documentsBytes)} · Images {formatBytes(space.imageBytes)}</small></div>)}</div>}
      {detail === "review" && <div className="storage-detail-list">{report.duplicateGroups.map((group) => <div className="storage-review-row" key={group.sha256}><strong>{group.sharedPhysicalFile ? "Shared file" : "Identical managed copies"} · {formatBytes(group.bytes)}</strong><span>{group.resources.map((resource) => resource.title).join(" · ")}</span><small>{group.sharedPhysicalFile ? "One physical file is associated with multiple resources; no duplicate bytes." : "Content hashes match. Review associations before taking action."}</small></div>)}{report.orphans.map((orphan) => <div className="storage-review-row" key={orphan.path}><strong>{orphan.path} · {formatBytes(orphan.bytes)}</strong><span>{orphan.reason ?? "No supported resource reference was found."}</span><button className="text-action" disabled={!orphan.deletable || busy} onClick={() => { if (!window.confirm(`Permanently delete ${orphan.path} (${formatBytes(orphan.bytes)})?`)) return; void storageRepository.deleteOrphan(orphan.path).then(refresh).catch((error) => setMessage(String(error))); }}><Trash2 size={13} /> Delete orphan…</button></div>)}{report.duplicateGroups.length === 0 && report.orphans.length === 0 && <p className="storage-muted">No duplicate groups or unused managed files found.</p>}</div>}
      {detail === "previous" && <div className="storage-detail-list">{report.previousLibraries.map((library) => <div className="storage-review-row" key={library.id}><strong>{formatBytes(library.bytes)} · {library.modifiedAt ? new Date(library.modifiedAt * 1000).toLocaleString() : "Date unavailable"}</strong><span className="storage-path">{library.path}</span><div className="storage-inline-actions"><button className="text-action" onClick={() => void storageRepository.openPrevious(library.id).catch((error) => setMessage(String(error)))}><FolderOpen size={13} /> Reveal</button><button className="text-action" disabled={!library.verified || busy} title={library.verified ? "Delete verified inactive library" : "This older directory is unverified and can only be revealed."} onClick={() => { if (!window.confirm(`Permanently delete this verified previous library (${formatBytes(library.bytes)})?`)) return; void storageRepository.deletePrevious(library.id).then(refresh).catch((error) => setMessage(String(error))); }}><Trash2 size={13} /> Delete</button>{!library.verified && <small><AlertTriangle size={12} /> Unverified; reveal only</small>}</div></div>)}{report.previousLibraries.length === 0 && <p className="storage-muted">No retained previous libraries.</p>}</div>}
      {report.externalReferences.length > 0 && <div className="storage-external"><strong>External references</strong><span>{report.externalReferences.filter((item) => item.available).length} of {report.externalReferences.length} available · external file bytes are not included</span>{report.externalReferences.filter((item) => !item.available).map((item) => <div key={item.id}><span>{item.title} · unavailable</span>{item.spaceIds[0] && <button className="text-action" onClick={() => openSpace(item.spaceIds[0])}>Open Space recovery</button>}</div>)}</div>}
      <div className="storage-cache-row"><span>Unused image cache {formatBytes(imageStats.clearableBytes)} clearable{imageStats.activeBytes > 0 ? ` · ${formatBytes(imageStats.activeBytes)} active` : ""}</span><button className="text-action" disabled={busy || (report.temporaryFiles.bytes === 0 && imageStats.clearableBytes === 0)} onClick={() => void clearCache()}><Trash2 size={13} /> Clear temporary files and unused caches</button></div>
      <p className="storage-muted">Active image viewers keep their cache leases. Vellum has no separate persistent PDF cache. Items stored in the library are untouched by cache cleanup.</p>
    </>}
  </section>;
}
