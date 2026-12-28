import { useEffect, useMemo, useState } from "react";
import { RotateCcw, X } from "lucide-react";
import { OverlayPortal } from "./OverlayPortal";
import {
  formatNumberWithUnit,
  normalizeHexColor,
  resolveEffectiveParameterValues,
  validateParameterValue,
  type ConfigurableManifest,
  type ConfigurableParameter,
  type ParameterScalar,
  type ParameterValues,
} from "./data/snippetConfig";

type Props = {
  manifest: ConfigurableManifest;
  initialValues?: ParameterValues;
  previewImage?: number[] | null;
  onPreview: (values: ParameterValues) => void;
  onApply: (values: ParameterValues) => void;
  onCancel: () => void;
};

export function SnippetConfigModal({
  manifest,
  initialValues,
  previewImage,
  onPreview,
  onApply,
  onCancel,
}: Props) {
  const baseline = useMemo(
    () => resolveEffectiveParameterValues(manifest, initialValues),
    [manifest, initialValues],
  );
  const [draftValues, setDraftValues] = useState<ParameterValues>(baseline);
  const [rawInputs, setRawInputs] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const param of manifest.parameters) {
      const value = baseline[param.id];
      if (param.type === "color" || param.type === "text" || param.type === "number") {
        map[param.id] = String(value);
      }
    }
    return map;
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!previewImage?.length) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(new Blob([Uint8Array.from(previewImage)], { type: "image/png" }));
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [previewImage]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);

  const updateValue = (param: ConfigurableParameter, nextRaw: unknown, textOverride?: string) => {
    if (textOverride !== undefined) {
      setRawInputs((current) => ({ ...current, [param.id]: textOverride }));
    }
    const result = validateParameterValue(param, nextRaw);
    if (!result.ok) {
      setErrors((current) => ({ ...current, [param.id]: result.error }));
      return;
    }
    setErrors((current) => {
      if (!(param.id in current)) return current;
      const copy = { ...current };
      delete copy[param.id];
      return copy;
    });
    const nextValues = { ...draftValues, [param.id]: result.normalized };
    setDraftValues(nextValues);
    if (param.type === "color" && textOverride === undefined) {
      setRawInputs((current) => ({ ...current, [param.id]: String(result.normalized) }));
    }
    onPreview(nextValues);
  };

  const resetOne = (param: ConfigurableParameter) => {
    const defaultValue = param.default;
    const nextValues = { ...draftValues, [param.id]: defaultValue };
    setDraftValues(nextValues);
    if (param.type === "color" || param.type === "text" || param.type === "number") {
      setRawInputs((current) => ({ ...current, [param.id]: String(defaultValue) }));
    }
    setErrors((current) => {
      if (!(param.id in current)) return current;
      const copy = { ...current };
      delete copy[param.id];
      return copy;
    });
    onPreview(nextValues);
  };

  const resetAll = () => {
    const defaults: ParameterValues = {};
    const nextRaw: Record<string, string> = {};
    for (const param of manifest.parameters) {
      defaults[param.id] = param.default;
      if (param.type === "color" || param.type === "text" || param.type === "number") {
        nextRaw[param.id] = String(param.default);
      }
    }
    setDraftValues(defaults);
    setRawInputs(nextRaw);
    setErrors({});
    onPreview(defaults);
  };

  const grouped = useMemo(() => {
    const sections = manifest.sections ?? [];
    if (!sections.length) {
      return [{ id: "__all", label: "", description: undefined, parameters: manifest.parameters }];
    }
    const groups = sections.map((section) => ({
      ...section,
      parameters: manifest.parameters.filter((param) => param.section === section.id),
    })).filter((group) => group.parameters.length > 0);
    const ungrouped = manifest.parameters.filter(
      (param) => !param.section || !sections.some((section) => section.id === param.section),
    );
    if (ungrouped.length > 0) {
      groups.push({ id: "__other", label: "General", description: undefined, parameters: ungrouped });
    }
    return groups;
  }, [manifest]);

  const hasErrors = Object.keys(errors).length > 0;
  const anyModified = manifest.parameters.some((param) => draftValues[param.id] !== param.default);

  return (
    <OverlayPortal className="modal-backdrop" dismiss={onCancel} dismissOnBackdrop>
      <section className="dialog snippet-config-dialog" role="dialog" aria-labelledby="snippet-config-title" onMouseDown={(event) => event.stopPropagation()}>
        <header>
          <div>
            <h2 id="snippet-config-title">{manifest.name}</h2>
            <small className="snippet-config-meta">v{manifest.version} · By {manifest.author}</small>
          </div>
          <button className="icon-button" onClick={onCancel} aria-label="Close">
            <X size={16} />
          </button>
        </header>
        <div className="snippet-config-body">
          {previewUrl && <img className="theme-import-preview" src={previewUrl} alt={`${manifest.name} preview`} />}
          {manifest.description && <p className="snippet-config-description">{manifest.description}</p>}
          {grouped.map((group) => (
            <section key={group.id} className="snippet-config-section">
              {group.label && (
                <div className="snippet-config-section-head">
                  <h3>{group.label}</h3>
                  {group.description && <p>{group.description}</p>}
                </div>
              )}
              <div className="snippet-config-fields">
                {group.parameters.map((param) => {
                  const value = draftValues[param.id] ?? param.default;
                  const error = errors[param.id];
                  const modified = value !== param.default;
                  const displayValue = formatDisplayValue(param, value);
                  return (
                    <div key={param.id} className={"snippet-config-field" + (error ? " has-error" : "")}>
                      <div className="snippet-config-field-head">
                        <label htmlFor={`snippet-param-${param.id}`}>
                          <strong>{param.label}</strong>
                          <span className="snippet-config-current">{displayValue}</span>
                        </label>
                        {modified && (
                          <button
                            type="button"
                            className="icon-button snippet-param-reset"
                            title={`Reset ${param.label}`}
                            aria-label={`Reset ${param.label}`}
                            onClick={() => resetOne(param)}
                          >
                            <RotateCcw size={13} />
                          </button>
                        )}
                      </div>
                      {param.description && <p className="snippet-config-field-desc">{param.description}</p>}
                      {renderControl(param, value, rawInputs[param.id], updateValue)}
                      {error && <p className="snippet-config-error" role="alert">{error}</p>}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
        <div className="dialog-actions snippet-config-actions">
          <button type="button" className="text-action" disabled={!anyModified} onClick={resetAll}>
            Reset all
          </button>
          <div className="snippet-config-actions-right">
            <button type="button" className="button quiet" onClick={onCancel}>
              Cancel
            </button>
            <button
              type="button"
              className="button"
              disabled={hasErrors}
              onClick={() => onApply(draftValues)}
            >
              Apply
            </button>
          </div>
        </div>
      </section>
    </OverlayPortal>
  );
}

function formatDisplayValue(param: ConfigurableParameter, value: ParameterScalar): string {
  switch (param.type) {
    case "number":
    case "range":
      return typeof value === "number" ? formatNumberWithUnit(value, param.unit ?? "") : String(value);
    case "boolean":
      return value ? "On" : "Off";
    case "select":
      return param.options.find((opt) => opt.value === value)?.label ?? String(value);
    default:
      return String(value);
  }
}

function renderControl(
  param: ConfigurableParameter,
  value: ParameterScalar,
  rawText: string | undefined,
  onChange: (param: ConfigurableParameter, nextRaw: unknown, textOverride?: string) => void,
) {
  const inputId = `snippet-param-${param.id}`;
  switch (param.type) {
    case "color": {
      const hex = normalizeHexColor(String(value)) ?? "#000000";
      const pickerValue = hex.length === 9 ? hex.slice(0, 7) : hex;
      return (
        <div className="snippet-color-control">
          <input
            aria-label={`${param.label} color picker`}
            type="color"
            value={pickerValue}
            onChange={(event) => onChange(param, event.target.value)}
          />
          <input
            id={inputId}
            type="text"
            value={rawText ?? String(value)}
            spellCheck={false}
            placeholder="#216ac1"
            onChange={(event) => onChange(param, event.target.value, event.target.value)}
          />
        </div>
      );
    }
    case "number":
      return (
        <div className="snippet-number-control">
          <input
            id={inputId}
            type="number"
            min={param.min}
            max={param.max}
            step={param.step ?? "any"}
            value={rawText ?? String(value)}
            onChange={(event) => {
              const text = event.target.value;
              const parsed = text.trim() === "" ? Number.NaN : Number(text);
              onChange(param, parsed, text);
            }}
          />
          {param.unit && <span className="snippet-unit-label">{param.unit}</span>}
        </div>
      );
    case "range":
      return (
        <div className="snippet-range-control">
          <input
            id={inputId}
            type="range"
            min={param.min}
            max={param.max}
            step={param.step}
            value={Number(value)}
            onChange={(event) => onChange(param, Number(event.target.value))}
          />
        </div>
      );
    case "boolean":
      return (
        <label className="css-snippet-toggle snippet-boolean-control">
          <input
            id={inputId}
            type="checkbox"
            checked={Boolean(value)}
            onChange={(event) => onChange(param, event.target.checked)}
          />
          <i aria-hidden="true" />
          <span>{Boolean(value) ? "Enabled" : "Disabled"}</span>
        </label>
      );
    case "select":
      return (
        <select
          id={inputId}
          value={String(value)}
          onChange={(event) => onChange(param, event.target.value)}
        >
          {param.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    case "text":
      return (
        <input
          id={inputId}
          type="text"
          value={rawText ?? String(value)}
          maxLength={param.maxLength ?? 200}
          onChange={(event) => onChange(param, event.target.value, event.target.value)}
        />
      );
  }
}
