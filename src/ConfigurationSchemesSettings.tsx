import { useEffect, useMemo, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Check, Download, FileUp, RotateCcw, Trash2 } from "lucide-react";
import { dashboardRepository } from "./data/dashboard.ts";
import { configurationSchemes, portableTemplate, sanitizeDashboard, type InstalledScheme, type SchemeCategory, type SchemeDocument } from "./data/configurationSchemes.ts";
import { noteTemplatesRepository } from "./data/noteTemplates.ts";
import { viewPreferencesRepository } from "./data/viewPreferences.ts";
import { OverlayPortal } from "./OverlayPortal";
import type { ShortcutPreferences } from "./data/shortcuts.ts";
import type { PersistentSpace } from "./data/spaces.ts";

const labels: Record<SchemeCategory, string> = { globalDashboard: "Global dashboard", spaceDashboard: "Reusable Space dashboard", shortcuts: "Keyboard shortcuts", editorAppearance: "Editor appearance", taskView: "Tasks view", calendarView: "Calendar view", sidebar: "Sidebar", noteTemplates: "Note templates" };
const categoryKeys = Object.keys(labels) as SchemeCategory[];
type Props = { spaces: PersistentSpace[]; shortcuts: ShortcutPreferences; onBusyChange?: (busy: boolean) => void };
type PreviewState = { path: string; document: SchemeDocument; importedId?: string };

export default function ConfigurationSchemesSettings({ spaces, shortcuts, onBusyChange }: Props) {
  const [installed, setInstalled] = useState<InstalledScheme[]>([]);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  useEffect(() => {
    if (!preview) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setPreview(null);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [preview]);
  const [checked, setChecked] = useState<Set<SchemeCategory>>(new Set());
  const [targets, setTargets] = useState<Set<string>>(new Set());
  const [layoutIndex, setLayoutIndex] = useState(0);
  const [exportName, setExportName] = useState("My Vellum setup");
  const [exportAuthor, setExportAuthor] = useState("");
  const [exportDescription, setExportDescription] = useState("");
  const [exportPreviewPath, setExportPreviewPath] = useState<string | null>(null);
  const [exporting, setExporting] = useState<Set<SchemeCategory>>(new Set(["globalDashboard", "spaceDashboard", "shortcuts", "editorAppearance", "taskView", "calendarView", "sidebar"]));
  const [message, setMessage] = useState("");
  const [conflicts, setConflicts] = useState<Set<SchemeCategory>>(new Set());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    onBusyChange?.(busy);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);
  const availableCategories = useMemo(() => preview ? categoryKeys.filter((key) => preview.document.categories[key] !== undefined) : [], [preview]);
  const spaceLayouts = preview?.document.categories.spaceDashboard as Array<{ label?: string; layout: unknown }> | undefined;
  const previewUrl = useMemo(() => preview?.document.previewData ? URL.createObjectURL(new Blob([Uint8Array.from(preview.document.previewData)])) : null, [preview]);
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);
  const refresh = async () => { try { setInstalled(await configurationSchemes.list()); } catch (error) { setMessage(String(error)); } };
  useEffect(() => { void refresh(); }, []);
  useEffect(() => { const changed = () => { void refresh(); }; window.addEventListener("vellum:configuration-schemes-changed", changed); return () => window.removeEventListener("vellum:configuration-schemes-changed", changed); }, []);

  const importScheme = async () => {
    setMessage("");
    try {
      const path = await open({ multiple: false, directory: false, filters: [{ name: "Vellum configuration scheme", extensions: ["velscheme"] }] });
      if (typeof path !== "string") return;
      const details = await configurationSchemes.inspect(path);
      setPreview({ path, document: details.document });
      setChecked(new Set(details.categories.filter((key): key is SchemeCategory => key in labels)));
      setConflicts(await findConflicts(details.document));
      setTargets(new Set()); setLayoutIndex(0);
    } catch (error) { setMessage(`Could not inspect scheme: ${String(error)}`); }
  };

  const findConflicts = async (document: SchemeDocument) => {
    const conflicts = new Set<SchemeCategory>();
    const mappings: Array<[SchemeCategory, string]> = [["shortcuts", "shortcuts.global"], ["editorAppearance", "editor.global"], ["taskView", "view.tasks.global"], ["calendarView", "view.calendar.global"], ["sidebar", "sidebar.global"]];
    for (const [category, key] of mappings) {
      const current = await viewPreferencesRepository.get(key);
      const incoming = document.categories[category];
      if (current && incoming && JSON.stringify(current) !== JSON.stringify(incoming)) conflicts.add(category);
    }
    if (document.categories.globalDashboard && JSON.stringify(await dashboardRepository.getLayout({ kind: "global" })) !== JSON.stringify(document.categories.globalDashboard)) conflicts.add("globalDashboard");
    if (document.categories.spaceDashboard && spaces.some((space) => !space.archived)) conflicts.add("spaceDashboard");
    return conflicts;
  };

  const exportScheme = async () => {
    setBusy(true); setMessage("");
    try {
      const categories: Record<string, unknown> = {};
      const read = async (key: SchemeCategory, preferenceKey: string) => { if (!exporting.has(key)) return; const value = await viewPreferencesRepository.get<Record<string, unknown>>(preferenceKey); if (value) categories[key] = value; };
      if (exporting.has("globalDashboard")) categories.globalDashboard = sanitizeDashboard(await dashboardRepository.getLayout({ kind: "global" }));
      if (exporting.has("spaceDashboard")) {
        const layouts = await Promise.all(spaces.filter((space) => !space.archived).map(async (space) => sanitizeDashboard(await dashboardRepository.getLayout({ kind: "space", spaceId: space.id }))));
        categories.spaceDashboard = layouts.map((layout, index) => ({ label: `Space layout ${index + 1}`, layout }));
      }
      if (exporting.has("shortcuts")) categories.shortcuts = shortcuts;
      await Promise.all([read("editorAppearance", "editor.global"), read("taskView", "view.tasks.global"), read("calendarView", "view.calendar.global"), read("sidebar", "sidebar.global")]);
      if (exporting.has("calendarView") && categories.calendarView && typeof categories.calendarView === "object") categories.calendarView = { ...(categories.calendarView as Record<string, unknown>), spaceFilter: "all" };
      if (exporting.has("noteTemplates")) {
        const templates = await noteTemplatesRepository.list(null);
        categories.noteTemplates = templates.filter((item) => portableTemplate(item.content)).map(({ title, content }) => ({ title, content }));
      }
      const id = (crypto.randomUUID?.() ?? `scheme-${Date.now()}`).replace(/_/g, "-").toLowerCase();
      const document: SchemeDocument = { manifest: { format: "org.vellum.configuration-scheme", formatVersion: 1, id, name: exportName.trim() || "Vellum configuration", author: exportAuthor.trim(), description: exportDescription.trim() }, categories };
      const path = await save({ defaultPath: `${id}.velscheme`, filters: [{ name: "Vellum configuration scheme", extensions: ["velscheme"] }] });
      if (path) { await configurationSchemes.export(path, document, exportPreviewPath); setMessage("Configuration scheme exported."); }
    } catch (error) { setMessage(`Could not export scheme: ${String(error)}`); }
    finally { setBusy(false); }
  };

  const selectedData = () => {
    if (!preview) return {};
    const result: Record<string, unknown> = {};
    for (const key of checked) {
      if (key === "spaceDashboard") {
        const source = spaceLayouts?.[layoutIndex];
        if (source) result.spaceDashboard = source.layout;
      } else result[key] = preview.document.categories[key];
    }
    return result;
  };
  const applyPreview = async () => {
    if (!preview || checked.size === 0) return;
    if (checked.has("spaceDashboard") && targets.size === 0) { setMessage("Select one or more Spaces for the reusable dashboard layout."); return; }
    setBusy(true); setMessage("");
    try {
      await configurationSchemes.import(preview.path);
      await configurationSchemes.apply(selectedData(), checked.has("spaceDashboard") ? [...targets] : []);
      setPreview(null); await refresh(); setMessage("Selected settings applied. Your previous configuration is available to restore.");
      window.setTimeout(() => window.location.reload(), 250);
    } catch (error) { setMessage(`Could not apply scheme: ${String(error)}`); }
    finally { setBusy(false); }
  };
  const applyInstalled = async (item: InstalledScheme) => {
    setBusy(true); setMessage("");
    try { const document = await configurationSchemes.get(item.id); setPreview({ path: "", importedId: item.id, document }); setChecked(new Set(Object.keys(document.categories).filter((key): key is SchemeCategory => key in labels))); setConflicts(await findConflicts(document)); setTargets(new Set()); setLayoutIndex(0); }
    catch (error) { setMessage(`Could not load scheme: ${String(error)}`); }
    finally { setBusy(false); }
  };
  const confirmApplyInstalled = async () => {
    if (!preview) return;
    if (checked.has("spaceDashboard") && targets.size === 0) { setMessage("Select one or more Spaces for the reusable dashboard layout."); return; }
    setBusy(true);
    try { await configurationSchemes.apply(selectedData(), checked.has("spaceDashboard") ? [...targets] : []); setPreview(null); setMessage("Selected settings applied. Your previous configuration is available to restore."); window.setTimeout(() => window.location.reload(), 250); }
    catch (error) { setMessage(`Could not apply scheme: ${String(error)}`); }
    finally { setBusy(false); }
  };
  const remove = async (item: InstalledScheme) => { if (!window.confirm(`Remove configuration scheme “${item.name}”? User resources will not be affected.`)) return; try { await configurationSchemes.remove(item.id); await refresh(); } catch (error) { setMessage(String(error)); } };
  const rename = async (item: InstalledScheme) => { const name = window.prompt("Rename configuration scheme", item.name); if (!name?.trim()) return; try { await configurationSchemes.rename(item.id, name); await refresh(); } catch (error) { setMessage(String(error)); } };
  const exportInstalled = async (item: InstalledScheme) => { try { const document = await configurationSchemes.get(item.id); const path = await save({ defaultPath: `${document.manifest.id}.velscheme`, filters: [{ name: "Vellum configuration scheme", extensions: ["velscheme"] }] }); if (path) { await configurationSchemes.export(path, document); setMessage("Configuration scheme exported."); } } catch (error) { setMessage(`Could not export scheme: ${String(error)}`); } };
  const restore = async () => { if (!window.confirm("Restore the previous configuration settings?")) return; try { const restored = await configurationSchemes.restorePrevious(); if (!restored) setMessage("No previous configuration copy is available."); else { setMessage("Previous settings restored."); window.setTimeout(() => window.location.reload(), 250); } } catch (error) { setMessage(String(error)); } };

  return <section className="setting-group configuration-schemes-settings" data-vellum="configuration-schemes">
    <div className="appearance-section-heading"><div><h2>Configuration schemes</h2><p>Share layouts and preferences without including your library content.</p></div><div className="theme-actions"><button className="button quiet" disabled={busy} onClick={() => void importScheme()}><FileUp size={14} /> Import scheme…</button><button className="button" disabled={busy || exporting.size === 0} onClick={() => void exportScheme()}><Download size={14} /> Export selected…</button></div></div>
    <details className="scheme-export-options"><summary>Export categories and metadata</summary><div className="scheme-export-grid">{categoryKeys.map((key) => <label key={key}><input type="checkbox" checked={exporting.has(key)} onChange={(event) => setExporting((current) => { const next = new Set(current); if (event.target.checked) next.add(key); else next.delete(key); return next; })} />{labels[key]}</label>)}</div><div className="scheme-export-meta"><input aria-label="Scheme name" value={exportName} maxLength={120} onChange={(event) => setExportName(event.target.value)} placeholder="Scheme name" /><input aria-label="Author" value={exportAuthor} maxLength={120} onChange={(event) => setExportAuthor(event.target.value)} placeholder="Author (optional)" /><input aria-label="Description" value={exportDescription} maxLength={2000} onChange={(event) => setExportDescription(event.target.value)} placeholder="Description (optional)" /></div><button className="text-action" onClick={async () => { const selected = await open({ multiple: false, directory: false, filters: [{ name: "PNG preview", extensions: ["png"] }] }); if (typeof selected === "string") setExportPreviewPath(selected); }}>Preview image: {exportPreviewPath ? exportPreviewPath.split(/[\\/]/).pop() : "None"}</button></details>
    <div className="scheme-installed-list">{installed.length ? installed.map((item) => <div className="scheme-installed-row" key={item.id}><span><strong>{item.name}</strong><small>{item.author || "No author"} · {item.categories.map((key) => labels[key as SchemeCategory] ?? key).join(", ")}</small></span><button className="text-action" disabled={busy} onClick={() => void applyInstalled(item)}>Apply…</button><button className="text-action" onClick={() => void exportInstalled(item)}>Export</button><button className="text-action" onClick={() => void rename(item)}>Rename</button><button className="icon-button" aria-label={`Remove ${item.name}`} onClick={() => void remove(item)}><Trash2 size={14} /></button></div>) : <p className="storage-muted">No installed schemes.</p>}</div>
    <button className="text-action scheme-restore-previous" disabled={busy} onClick={() => void restore()}><RotateCcw size={14} /> Restore Previous Configuration</button>{message && <p className="appearance-note" role="status">{message}</p>}
    {preview && <OverlayPortal className="scheme-preview-overlay" dismiss={() => setPreview(null)}><section className="scheme-preview-dialog" role="dialog" aria-modal="true" aria-label={`Preview ${preview.document.manifest.name}`}><header><div><h3>{preview.document.manifest.name}</h3><p>{preview.document.manifest.author}{preview.document.manifest.description ? ` · ${preview.document.manifest.description}` : ""}</p></div><button className="icon-button" aria-label="Close scheme preview" onClick={() => setPreview(null)}>×</button></header>{previewUrl && <img className="scheme-preview-image" src={previewUrl} alt={`${preview.document.manifest.name} preview`} />}<p className="scheme-privacy-note">Only checked preferences are applied. Notes, documents, tasks, events, and study history are not included.</p><div className="scheme-preview-categories">{availableCategories.map((key) => <label key={key}><input type="checkbox" checked={checked.has(key)} onChange={(event) => setChecked((current) => { const next=new Set(current);if(event.target.checked)next.add(key);else next.delete(key);return next; })} /><span><strong>{labels[key]}</strong><small>{conflicts.has(key) ? "Current settings differ and will be replaced if selected." : key === "spaceDashboard" ? `${preview.document.categories.spaceDashboard instanceof Array ? preview.document.categories.spaceDashboard.length : 0} reusable layout(s)` : key === "noteTemplates" ? `${preview.document.categories.noteTemplates instanceof Array ? preview.document.categories.noteTemplates.length : 0} templates` : "No current preference conflict detected."}</small></span></label>)}</div>{checked.has("spaceDashboard") && spaceLayouts?.length ? <div className="scheme-target-picker"><label>Reusable layout<select value={layoutIndex} onChange={(event) => setLayoutIndex(Number(event.target.value))}>{spaceLayouts.map((layout, index) => <option key={index} value={index}>{layout.label ?? `Layout ${index + 1}`}</option>)}</select></label><p>Apply this layout to selected Spaces:</p>{spaces.filter((space) => !space.archived).map((space) => <label key={space.id}><input type="checkbox" checked={targets.has(space.id)} onChange={(event) => setTargets((current) => {const next=new Set(current);if(event.target.checked)next.add(space.id);else next.delete(space.id);return next;})} />{space.name}</label>)}</div> : null}<footer><button className="button quiet" disabled={busy} onClick={() => setPreview(null)}>Cancel</button><button className="button" disabled={busy || checked.size === 0} onClick={() => void (preview.importedId ? confirmApplyInstalled() : applyPreview())}>{busy ? "Applying…" : <><Check size={14} /> Apply selected</>}</button></footer></section></OverlayPortal>}
  </section>;
}
