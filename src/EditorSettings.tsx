import { useEffect, useState } from "react";
import { DEFAULT_EDITOR_PREFERENCES, loadEditorPreferences, saveEditorPreferences, useEditorPreferences, type EditorPreferences } from "./data/editorPreferences";

const families = [
  ["", "Theme default"], ["system-ui", "System sans serif"], ["Arial", "Arial"],
  ["Georgia", "Georgia"], ["Times New Roman", "Times New Roman"],
  ["ui-monospace", "System monospace"],
];

export default function EditorSettings() {
  const preferences = useEditorPreferences();
  const [message, setMessage] = useState<string | null>(null);
  const [fontDraft, setFontDraft] = useState("");
  useEffect(() => { setFontDraft(preferences.fontFamily && !families.some(([value]) => value === preferences.fontFamily) ? preferences.fontFamily : ""); }, [preferences.fontFamily]);
  useEffect(() => { void loadEditorPreferences().catch((reason) => setMessage(`Could not load editor settings: ${String(reason)}`)); }, []);
  const [installedFamilies, setInstalledFamilies] = useState<string[]>([]);
  const fontAccess = (window as Window & { queryLocalFonts?: () => Promise<Array<{ family: string }>> }).queryLocalFonts;
  const browseFonts = async () => {
    if (!fontAccess) return;
    try { setInstalledFamilies([...new Set((await fontAccess.call(window)).map((font) => font.family).filter((family) => /^[\p{L}\p{N} ._-]+$/u.test(family)))].sort((a, b) => a.localeCompare(b))); }
    catch (reason) { setMessage(`Could not list installed fonts: ${String(reason)}`); }
  };
  const update = (patch: Partial<EditorPreferences>) => {
    setMessage(null);
    void saveEditorPreferences({ ...preferences, ...patch }).catch((reason) => setMessage(`Could not save editor settings: ${String(reason)}`));
  };
  return <section className="setting-group editor-settings" data-settings-section="editor">
    <div className="appearance-section-heading"><div><h2>Editor</h2><p>Choose how notes look and open. Theme typography is used unless you set an override.</p></div><button className="text-action" onClick={() => update(DEFAULT_EDITOR_PREFERENCES)}>Reset to defaults</button></div>
    <div className="editor-settings-grid">
      <label>Font family<select value={preferences.fontFamily ?? ""} onChange={(event) => update({ fontFamily: event.target.value || null })}>{families.map(([value, name]) => <option key={value} value={value}>{name}</option>)}{installedFamilies.filter((family) => !families.some(([value]) => value === family)).map((family) => <option key={family} value={family}>{family}</option>)}{preferences.fontFamily && !families.some(([value]) => value === preferences.fontFamily) && !installedFamilies.includes(preferences.fontFamily) && <option value={preferences.fontFamily}>{preferences.fontFamily}</option>}</select></label>
      <label>Installed font name<input type="text" value={fontDraft} placeholder="Optional font name" maxLength={100} onChange={(event) => { setFontDraft(event.target.value); update({ fontFamily: event.target.value || null }); }} /></label>
      <label>Font size<select value={preferences.fontSize ?? ""} onChange={(event) => update({ fontSize: event.target.value ? Number(event.target.value) : null })}><option value="">Theme default</option>{[12, 14, 16, 18, 20, 22, 24, 28, 32].map((size) => <option key={size} value={size}>{size} px</option>)}</select></label>
      <label>Line height<select value={preferences.lineHeight ?? ""} onChange={(event) => update({ lineHeight: event.target.value ? Number(event.target.value) : null })}><option value="">Theme default</option>{[1.2, 1.4, 1.6, 1.75, 2, 2.25].map((height) => <option key={height} value={height}>{height}</option>)}</select></label>
      <label>Paragraph spacing<select value={preferences.paragraphSpacing ?? ""} onChange={(event) => update({ paragraphSpacing: event.target.value ? Number(event.target.value) : null })}><option value="">Theme default</option>{[0, 4, 8, 12, 16, 24, 32].map((spacing) => <option key={spacing} value={spacing}>{spacing} px</option>)}</select></label>
      <label>Content width<select value={preferences.contentWidth ?? ""} onChange={(event) => update({ contentWidth: event.target.value === "full" ? "full" : event.target.value ? Number(event.target.value) : null })}><option value="">Theme default</option><option value="full">Full width</option>{[560, 680, 760, 900, 1100, 1400].map((width) => <option key={width} value={width}>{width} px</option>)}</select></label>
      <label>Default mode<select value={preferences.defaultMode} onChange={(event) => update({ defaultMode: event.target.value as EditorPreferences["defaultMode"] })}><option value="live">Live Preview</option><option value="source">Source</option><option value="reading">Reading</option></select></label>
      <label>Code font family<input type="text" value={preferences.codeFontFamily ?? ""} maxLength={100} placeholder="Theme default" onChange={(event) => update({ codeFontFamily: event.target.value || null })} /></label>
      <label>Code font size<select value={preferences.codeFontSize ?? ""} onChange={(event) => update({ codeFontSize: event.target.value ? Number(event.target.value) : null })}><option value="">Theme default</option>{[11, 12, 13, 14, 15, 16, 18, 20, 24].map((size) => <option key={size} value={size}>{size} px</option>)}</select></label>
      <label className="editor-settings-checkbox"><input type="checkbox" checked={preferences.showCodeLineNumbers} onChange={(event) => update({ showCodeLineNumbers: event.target.checked })} />Show code line numbers</label>
      <label className="editor-settings-checkbox"><input type="checkbox" checked={preferences.wrapCodeLines} onChange={(event) => update({ wrapCodeLines: event.target.checked })} />Wrap code lines</label>
      <label className="editor-settings-checkbox"><input type="checkbox" checked={preferences.showBacklinks} onChange={(event) => update({ showBacklinks: event.target.checked })} />Show backlinks below notes</label>
    </div>{fontAccess && <button className="text-action editor-font-browse" type="button" onClick={() => void browseFonts()}>Browse installed fonts</button>}{message && <p role="status" className="appearance-note">{message}</p>}
  </section>;
}
