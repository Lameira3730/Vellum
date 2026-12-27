export type ConfigurableSection = {
  id: string;
  label: string;
  description?: string;
};

export type ConfigurableSelectOption = {
  value: string;
  label: string;
};

type BaseParameter = {
  id: string;
  cssVar: string;
  label: string;
  description?: string;
  section?: string;
};

export type ColorParameter = BaseParameter & {
  type: "color";
  default: string;
};

export type NumberParameter = BaseParameter & {
  type: "number";
  default: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
};

export type RangeParameter = BaseParameter & {
  type: "range";
  default: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
};

export type BooleanParameter = BaseParameter & {
  type: "boolean";
  default: boolean;
  trueValue?: string;
  falseValue?: string;
};

export type SelectParameter = BaseParameter & {
  type: "select";
  default: string;
  options: ConfigurableSelectOption[];
};

export type TextParameter = BaseParameter & {
  type: "text";
  default: string;
  maxLength?: number;
  allowEmpty?: boolean;
};

export type ConfigurableParameter =
  | ColorParameter
  | NumberParameter
  | RangeParameter
  | BooleanParameter
  | SelectParameter
  | TextParameter;

export type ConfigurableManifest = {
  formatVersion: 1;
  id: string;
  name: string;
  author: string;
  version: string;
  description?: string;
  stylesheet: string;
  preview?: string;
  sections?: ConfigurableSection[];
  parameters: ConfigurableParameter[];
};

export type ParameterScalar = string | number | boolean;
export type ParameterValues = Record<string, ParameterScalar>;

const ALLOWED_UNITS = new Set(["", "px", "rem", "em", "%", "deg", "ms", "s", "vw", "vh"]);

export function isValidIdentifier(value: string): boolean {
  return value.length > 0 && value.length <= 64 && /^[a-zA-Z0-9_-]+$/.test(value);
}

export function isValidCssVar(value: string): boolean {
  return value.length >= 3 && value.length <= 64 && /^--[a-zA-Z0-9_-]+$/.test(value);
}

export function normalizeHexColor(raw: string): string | null {
  const trimmed = raw.trim();
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(trimmed);
  if (!match) return null;
  const hex = match[1].toLowerCase();
  if (hex.length === 3) {
    return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
  }
  return `#${hex}`;
}

export function isSafeCssScalar(raw: string): boolean {
  if (/[\0\r\n;{}\\]/.test(raw) || raw.includes("/*") || raw.includes("*/")) {
    return false;
  }
  return !/(?:url\(|expression\(|javascript:|https?:|data:|file:|@import)/i.test(raw);
}

export function formatNumberWithUnit(num: number, unit = ""): string {
  const normalized = Object.is(num, -0) ? 0 : num;
  const rounded = Math.abs(normalized - Math.round(normalized)) < 1e-9
    ? String(Math.round(normalized))
    : Number(normalized.toFixed(4)).toString();
  return `${rounded}${unit}`;
}

export function validateParameterValue(
  param: ConfigurableParameter,
  value: unknown,
): { ok: true; cssValue: string; normalized: ParameterScalar } | { ok: false; error: string } {
  if (!isValidCssVar(param.cssVar)) {
    return { ok: false, error: "Invalid CSS custom property name." };
  }
  switch (param.type) {
    case "color": {
      if (typeof value !== "string") return { ok: false, error: "Color must be a HEX string." };
      const normalized = normalizeHexColor(value);
      if (!normalized) return { ok: false, error: "Enter a valid HEX color (#RGB, #RRGGBB, or #RRGGBBAA)." };
      return { ok: true, cssValue: normalized, normalized };
    }
    case "number": {
      const unit = param.unit ?? "";
      if (!ALLOWED_UNITS.has(unit)) return { ok: false, error: "Unsupported CSS unit." };
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return { ok: false, error: "Enter a valid number." };
      }
      if (param.min !== undefined && value < param.min) {
        return { ok: false, error: `Value must be at least ${param.min}${unit}.` };
      }
      if (param.max !== undefined && value > param.max) {
        return { ok: false, error: `Value must be at most ${param.max}${unit}.` };
      }
      return { ok: true, cssValue: formatNumberWithUnit(value, unit), normalized: value };
    }
    case "range": {
      const unit = param.unit ?? "";
      if (!ALLOWED_UNITS.has(unit)) return { ok: false, error: "Unsupported CSS unit." };
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return { ok: false, error: "Enter a valid number." };
      }
      if (value < param.min || value > param.max) {
        return { ok: false, error: `Value must be between ${param.min}${unit} and ${param.max}${unit}.` };
      }
      return { ok: true, cssValue: formatNumberWithUnit(value, unit), normalized: value };
    }
    case "boolean": {
      if (typeof value !== "boolean") return { ok: false, error: "Value must be a boolean." };
      const cssValue = value ? (param.trueValue ?? "1") : (param.falseValue ?? "0");
      if (!isSafeCssScalar(cssValue)) return { ok: false, error: "Boolean CSS value is unsafe." };
      return { ok: true, cssValue, normalized: value };
    }
    case "select": {
      if (typeof value !== "string") return { ok: false, error: "Select a valid option." };
      if (!param.options.some((opt) => opt.value === value)) {
        return { ok: false, error: "Selected option is not valid." };
      }
      if (!isSafeCssScalar(value)) return { ok: false, error: "Option CSS value is unsafe." };
      return { ok: true, cssValue: value, normalized: value };
    }
    case "text": {
      if (typeof value !== "string") return { ok: false, error: "Text value must be a string." };
      const limit = Math.min(200, param.maxLength ?? 200);
      if ([...value].length > limit) {
        return { ok: false, error: `Text may not exceed ${limit} characters.` };
      }
      if (!param.allowEmpty && value.trim().length === 0) {
        return { ok: false, error: "Text value cannot be empty." };
      }
      if (!isSafeCssScalar(value)) {
        return { ok: false, error: "Text contains disallowed CSS syntax or URLs." };
      }
      return { ok: true, cssValue: value, normalized: value };
    }
  }
}

export function resolveEffectiveParameterValues(
  manifest: ConfigurableManifest,
  storedValues?: ParameterValues,
): ParameterValues {
  const resolved: ParameterValues = {};
  for (const param of manifest.parameters) {
    const candidate = storedValues?.[param.id];
    if (candidate !== undefined) {
      const checked = validateParameterValue(param, candidate);
      if (checked.ok) {
        resolved[param.id] = checked.normalized;
        continue;
      }
    }
    resolved[param.id] = param.default;
  }
  return resolved;
}

export function generateParameterOverrideCss(
  manifest: ConfigurableManifest,
  values?: ParameterValues,
): string {
  if (!manifest.parameters.length) return "";
  const declarations: string[] = [];
  for (const param of manifest.parameters) {
    const candidate = values?.[param.id];
    const checked = candidate !== undefined
      ? validateParameterValue(param, candidate)
      : validateParameterValue(param, param.default);
    const fallback = checked.ok ? checked : validateParameterValue(param, param.default);
    if (fallback.ok) {
      declarations.push(`  ${param.cssVar}: ${fallback.cssValue};`);
    }
  }
  if (!declarations.length) return "";
  return `:root, :root[data-theme] {\n${declarations.join("\n")}\n}`;
}
