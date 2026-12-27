import { useEffect, useState } from "react";
import { remindersRepository, type ReminderInput } from "./data/reminders";

const PRESETS = [{ label: "At time", seconds: 0 }, { label: "10 min before", seconds: -600 }, { label: "1 hour before", seconds: -3600 }, { label: "1 day before", seconds: -86400 }];

export function ReminderControls({ itemKind, itemId, anchorAt }: { itemKind: "task" | "event"; itemId: string; anchorAt: number | null }) {
  const [values, setValues] = useState<ReminderInput[]>([]);
  const [custom, setCustom] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => { let active = true; void remindersRepository.list(itemKind, itemId).then((rows) => { if (active) setValues(rows.map(({ triggerAt, offsetSeconds }) => ({ triggerAt, offsetSeconds }))); }).catch(() => { if (active) setMessage("Could not load reminders."); }); return () => { active = false; }; }, [itemKind, itemId]);
  const persist = async (next: ReminderInput[]) => { setValues(next); setMessage(""); try { await remindersRepository.replace(itemKind, itemId, next); } catch { setMessage("Could not save reminders."); } };
  return <details className="reminder-controls" data-vellum="reminder-controls"><summary>Reminders <span>{values.length || "Off"}</span></summary>
    <div className="reminder-controls-body"><div className="reminder-presets">{PRESETS.map((preset) => <button key={preset.label} type="button" className="button quiet" disabled={!anchorAt} onClick={() => { if (!anchorAt) return; void persist([...values, { triggerAt: anchorAt + preset.seconds, offsetSeconds: preset.seconds }]); }}>{preset.label}</button>)}</div>
      <label className="reminder-custom">Custom date &amp; time<input aria-label="Custom reminder date and time" type="datetime-local" value={custom} onChange={(event) => setCustom(event.target.value)} /></label>
      <button type="button" className="text-action" disabled={!custom} onClick={() => { if (custom) void persist([...values, { triggerAt: Math.floor(new Date(custom).getTime() / 1000), offsetSeconds: null }]); setCustom(""); }}>Add custom</button>
      {values.map((value, index) => <div className="reminder-row" key={`${value.triggerAt}-${index}`}><input aria-label={`Reminder ${index + 1} date and time`} type="datetime-local" value={localDateTimeInput(value.triggerAt)} onChange={(event) => { const triggerAt = Math.floor(new Date(event.target.value).getTime() / 1000); if (Number.isFinite(triggerAt)) void persist(values.map((current, position) => position === index ? { triggerAt, offsetSeconds: null } : current)); }} /><button type="button" className="text-action" onClick={() => void persist(values.filter((_, current) => current !== index))}>Remove</button></div>)}
      {message && <small role="status">{message}</small>}{!anchorAt && <small>Set a due date or event time to use relative reminders.</small>}</div>
  </details>;
}

function localDateTimeInput(timestamp: number): string {
  const date = new Date(timestamp * 1000);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}
