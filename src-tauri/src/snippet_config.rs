use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashSet};
use std::io::{Cursor, Read, Write};
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

pub(crate) const MAX_VELSNIPPET_BYTES: u64 = 10 * 1024 * 1024;
const MAX_VELSNIPPET_UNPACKED_BYTES: u64 = 16 * 1024 * 1024;
const MAX_VELSNIPPET_ENTRIES: usize = 16;
const MAX_SNIPPET_PREVIEW_BYTES: usize = 5 * 1024 * 1024;
const ALLOWED_UNITS: &[&str] = &["", "px", "rem", "em", "%", "deg", "ms", "s", "vw", "vh"];

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SnippetManifest {
    pub format_version: u32,
    pub id: String,
    pub name: String,
    pub author: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    pub stylesheet: String,
    #[serde(default)]
    pub preview: Option<String>,
    #[serde(default)]
    pub sections: Vec<SnippetSection>,
    #[serde(default)]
    pub parameters: Vec<SnippetParameter>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SnippetSection {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SnippetSelectOption {
    pub value: String,
    pub label: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum SnippetParameter {
    #[serde(rename_all = "camelCase")]
    Color {
        id: String,
        css_var: String,
        label: String,
        #[serde(default)]
        description: Option<String>,
        #[serde(default)]
        section: Option<String>,
        default: String,
    },
    #[serde(rename_all = "camelCase")]
    Number {
        id: String,
        css_var: String,
        label: String,
        #[serde(default)]
        description: Option<String>,
        #[serde(default)]
        section: Option<String>,
        default: f64,
        #[serde(default)]
        min: Option<f64>,
        #[serde(default)]
        max: Option<f64>,
        #[serde(default)]
        step: Option<f64>,
        #[serde(default)]
        unit: String,
    },
    #[serde(rename_all = "camelCase")]
    Range {
        id: String,
        css_var: String,
        label: String,
        #[serde(default)]
        description: Option<String>,
        #[serde(default)]
        section: Option<String>,
        default: f64,
        min: f64,
        max: f64,
        step: f64,
        #[serde(default)]
        unit: String,
    },
    #[serde(rename_all = "camelCase")]
    Boolean {
        id: String,
        css_var: String,
        label: String,
        #[serde(default)]
        description: Option<String>,
        #[serde(default)]
        section: Option<String>,
        default: bool,
        #[serde(default)]
        true_value: Option<String>,
        #[serde(default)]
        false_value: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Select {
        id: String,
        css_var: String,
        label: String,
        #[serde(default)]
        description: Option<String>,
        #[serde(default)]
        section: Option<String>,
        default: String,
        options: Vec<SnippetSelectOption>,
    },
    #[serde(rename_all = "camelCase")]
    Text {
        id: String,
        css_var: String,
        label: String,
        #[serde(default)]
        description: Option<String>,
        #[serde(default)]
        section: Option<String>,
        default: String,
        #[serde(default)]
        max_length: Option<usize>,
        #[serde(default)]
        allow_empty: Option<bool>,
    },
}

impl SnippetParameter {
    pub fn id(&self) -> &str {
        match self {
            Self::Color { id, .. }
            | Self::Number { id, .. }
            | Self::Range { id, .. }
            | Self::Boolean { id, .. }
            | Self::Select { id, .. }
            | Self::Text { id, .. } => id,
        }
    }

    pub fn css_var(&self) -> &str {
        match self {
            Self::Color { css_var, .. }
            | Self::Number { css_var, .. }
            | Self::Range { css_var, .. }
            | Self::Boolean { css_var, .. }
            | Self::Select { css_var, .. }
            | Self::Text { css_var, .. } => css_var,
        }
    }

    pub fn label(&self) -> &str {
        match self {
            Self::Color { label, .. }
            | Self::Number { label, .. }
            | Self::Range { label, .. }
            | Self::Boolean { label, .. }
            | Self::Select { label, .. }
            | Self::Text { label, .. } => label,
        }
    }

    pub fn section(&self) -> Option<&str> {
        match self {
            Self::Color { section, .. }
            | Self::Number { section, .. }
            | Self::Range { section, .. }
            | Self::Boolean { section, .. }
            | Self::Select { section, .. }
            | Self::Text { section, .. } => section.as_deref(),
        }
    }

    #[allow(dead_code)]
    pub fn default_json_value(&self) -> Value {
        match self {
            Self::Color { default, .. } => Value::String(default.clone()),
            Self::Number { default, .. } | Self::Range { default, .. } => {
                serde_json::json!(default)
            }
            Self::Boolean { default, .. } => Value::Bool(*default),
            Self::Select { default, .. } | Self::Text { default, .. } => {
                Value::String(default.clone())
            }
        }
    }

    pub fn with_default(&self, value: &Value) -> Result<Self, String> {
        let mut cloned = self.clone();
        match (&mut cloned, value) {
            (Self::Color { default, .. }, Value::String(raw)) => {
                *default = normalize_hex_color(raw)?;
            }
            (Self::Number { default, .. } | Self::Range { default, .. }, Value::Number(num)) => {
                let number = num.as_f64().ok_or("Invalid numeric value.")?;
                validate_parameter_value(self, value)?;
                *default = number;
            }
            (Self::Boolean { default, .. }, Value::Bool(flag)) => {
                *default = *flag;
            }
            (Self::Select { default, .. } | Self::Text { default, .. }, Value::String(raw)) => {
                validate_parameter_value(self, value)?;
                *default = raw.clone();
            }
            _ => return Err("Parameter default type mismatch.".into()),
        }
        Ok(cloned)
    }
}

pub(crate) fn is_valid_identifier(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

pub(crate) fn is_valid_css_var(name: &str) -> bool {
    name.starts_with("--")
        && name.len() >= 3
        && name.len() <= 64
        && name[2..]
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

pub(crate) fn normalize_hex_color(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let Some(hex) = trimmed.strip_prefix('#') else {
        return Err("Color must be a HEX value starting with #.".into());
    };
    if !matches!(hex.len(), 3 | 6 | 8) || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Color must be a valid #RGB, #RRGGBB, or #RRGGBBAA HEX value.".into());
    }
    if hex.len() == 3 {
        let mut expanded = String::with_capacity(7);
        expanded.push('#');
        for ch in hex.chars() {
            let lower = ch.to_ascii_lowercase();
            expanded.push(lower);
            expanded.push(lower);
        }
        Ok(expanded)
    } else {
        Ok(format!("#{}", hex.to_ascii_lowercase()))
    }
}

pub(crate) fn validate_safe_css_scalar(raw: &str) -> Result<(), String> {
    if raw.contains('\0')
        || raw.contains('\n')
        || raw.contains('\r')
        || raw.contains(';')
        || raw.contains('{')
        || raw.contains('}')
        || raw.contains('\\')
        || raw.contains("/*")
        || raw.contains("*/")
    {
        return Err("Parameter value contains disallowed CSS syntax characters.".into());
    }
    let lower = raw.to_ascii_lowercase();
    if lower.contains("url(")
        || lower.contains("expression(")
        || lower.contains("javascript:")
        || lower.contains("http:")
        || lower.contains("https:")
        || lower.contains("data:")
        || lower.contains("file:")
        || lower.contains("@import")
    {
        return Err("Parameter value contains a blocked directive or external resource.".into());
    }
    Ok(())
}

pub(crate) fn validate_unit(unit: &str) -> Result<(), String> {
    if ALLOWED_UNITS.contains(&unit) {
        Ok(())
    } else {
        Err(format!("Unsupported CSS unit: {unit}"))
    }
}

pub(crate) fn validate_snippet_manifest(manifest: &SnippetManifest) -> Result<(), String> {
    if manifest.format_version != 1 {
        return Err("Unsupported .velsnippet format version.".into());
    }
    if manifest.id.is_empty()
        || manifest.id.len() > 80
        || !manifest
            .id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err("Snippet ID must contain only lowercase letters, digits, and hyphens.".into());
    }
    if manifest.name.trim().is_empty()
        || manifest.name.len() > 120
        || manifest.author.trim().is_empty()
        || manifest.author.len() > 120
        || manifest.version.trim().is_empty()
        || manifest.version.len() > 40
    {
        return Err("Snippet name, author, or version is invalid.".into());
    }
    if manifest.stylesheet != "snippet.css" {
        return Err("Snippet stylesheet must be snippet.css at the package root.".into());
    }
    if let Some(preview) = &manifest.preview {
        if preview != "preview.png" {
            return Err("Snippet preview must be preview.png at the package root.".into());
        }
    }
    let mut section_ids = HashSet::new();
    for section in &manifest.sections {
        if !is_valid_identifier(&section.id)
            || section.label.trim().is_empty()
            || section.label.len() > 80
        {
            return Err("Snippet section definition is invalid.".into());
        }
        if !section_ids.insert(section.id.as_str()) {
            return Err(format!("Duplicate snippet section ID: {}", section.id));
        }
    }
    if manifest.parameters.len() > 128 {
        return Err("Snippet declares too many parameters.".into());
    }
    let mut param_ids = HashSet::new();
    let mut css_vars = HashSet::new();
    for param in &manifest.parameters {
        if !is_valid_identifier(param.id()) {
            return Err(format!("Invalid parameter ID: {}", param.id()));
        }
        if !param_ids.insert(param.id()) {
            return Err(format!("Duplicate parameter ID: {}", param.id()));
        }
        if !is_valid_css_var(param.css_var()) {
            return Err(format!("Invalid CSS custom property: {}", param.css_var()));
        }
        if !css_vars.insert(param.css_var()) {
            return Err(format!("Duplicate CSS custom property: {}", param.css_var()));
        }
        if param.label().trim().is_empty() || param.label().len() > 80 {
            return Err("Parameter label is invalid.".into());
        }
        if let Some(section) = param.section() {
            if !section_ids.is_empty() && !section_ids.contains(section) {
                return Err(format!("Parameter references unknown section: {section}"));
            }
        }
        match param {
            SnippetParameter::Color { default, .. } => {
                normalize_hex_color(default)?;
            }
            SnippetParameter::Number {
                default,
                min,
                max,
                step,
                unit,
                ..
            } => {
                validate_unit(unit)?;
                if !default.is_finite() {
                    return Err("Number parameter default must be finite.".into());
                }
                if let Some(min) = min {
                    if !min.is_finite() {
                        return Err("Number parameter min must be finite.".into());
                    }
                }
                if let Some(max) = max {
                    if !max.is_finite() {
                        return Err("Number parameter max must be finite.".into());
                    }
                }
                if let (Some(min), Some(max)) = (min, max) {
                    if min > max {
                        return Err("Number parameter min cannot exceed max.".into());
                    }
                }
                if let Some(step) = step {
                    if !step.is_finite() || *step <= 0.0 {
                        return Err("Number parameter step must be positive.".into());
                    }
                }
                validate_parameter_value(param, &serde_json::json!(default))?;
            }
            SnippetParameter::Range {
                default,
                min,
                max,
                step,
                unit,
                ..
            } => {
                validate_unit(unit)?;
                if !default.is_finite()
                    || !min.is_finite()
                    || !max.is_finite()
                    || !step.is_finite()
                    || min >= max
                    || *step <= 0.0
                {
                    return Err("Range parameter bounds or step are invalid.".into());
                }
                validate_parameter_value(param, &serde_json::json!(default))?;
            }
            SnippetParameter::Boolean {
                true_value,
                false_value,
                ..
            } => {
                if let Some(val) = true_value {
                    if val.trim().is_empty() {
                        return Err("Boolean trueValue cannot be empty.".into());
                    }
                    validate_safe_css_scalar(val)?;
                }
                if let Some(val) = false_value {
                    if val.trim().is_empty() {
                        return Err("Boolean falseValue cannot be empty.".into());
                    }
                    validate_safe_css_scalar(val)?;
                }
            }
            SnippetParameter::Select {
                default, options, ..
            } => {
                if options.is_empty() || options.len() > 64 {
                    return Err("Select parameter must declare between 1 and 64 options.".into());
                }
                for option in options {
                    if option.label.trim().is_empty()
                        || option.label.len() > 80
                        || option.value.trim().is_empty()
                        || option.value.len() > 200
                    {
                        return Err("Select option label or value is invalid.".into());
                    }
                    validate_safe_css_scalar(&option.value)?;
                }
                if !options.iter().any(|opt| &opt.value == default) {
                    return Err("Select parameter default must match a declared option.".into());
                }
            }
            SnippetParameter::Text {
                default,
                max_length,
                ..
            } => {
                if max_length.is_some_and(|len| len == 0 || len > 200) {
                    return Err("Text parameter maxLength must be between 1 and 200.".into());
                }
                validate_parameter_value(param, &Value::String(default.clone()))?;
            }
        }
    }
    Ok(())
}

pub(crate) fn validate_parameter_value(
    param: &SnippetParameter,
    value: &Value,
) -> Result<String, String> {
    match param {
        SnippetParameter::Color { .. } => {
            let raw = value
                .as_str()
                .ok_or("Color parameter value must be a string.")?;
            normalize_hex_color(raw)
        }
        SnippetParameter::Number {
            min, max, unit, ..
        } => {
            let number = value
                .as_f64()
                .ok_or("Number parameter value must be a number.")?;
            if !number.is_finite() {
                return Err("Number parameter value must be finite.".into());
            }
            if let Some(min) = min {
                if number < *min {
                    return Err(format!("Value must be at least {min}{unit}."));
                }
            }
            if let Some(max) = max {
                if number > *max {
                    return Err(format!("Value must be at most {max}{unit}."));
                }
            }
            Ok(format_number_with_unit(number, unit))
        }
        SnippetParameter::Range {
            min, max, unit, ..
        } => {
            let number = value
                .as_f64()
                .ok_or("Range parameter value must be a number.")?;
            if !number.is_finite() {
                return Err("Range parameter value must be finite.".into());
            }
            if number < *min || number > *max {
                return Err(format!("Value must be between {min}{unit} and {max}{unit}."));
            }
            Ok(format_number_with_unit(number, unit))
        }
        SnippetParameter::Boolean {
            true_value,
            false_value,
            ..
        } => {
            let flag = value
                .as_bool()
                .ok_or("Boolean parameter value must be true or false.")?;
            let formatted = if flag {
                true_value.as_deref().unwrap_or("1")
            } else {
                false_value.as_deref().unwrap_or("0")
            };
            validate_safe_css_scalar(formatted)?;
            Ok(formatted.to_owned())
        }
        SnippetParameter::Select { options, .. } => {
            let raw = value
                .as_str()
                .ok_or("Select parameter value must be a string.")?;
            if !options.iter().any(|opt| opt.value == raw) {
                return Err("Selected option is not valid for this parameter.".into());
            }
            validate_safe_css_scalar(raw)?;
            Ok(raw.to_owned())
        }
        SnippetParameter::Text {
            max_length,
            allow_empty,
            ..
        } => {
            let raw = value
                .as_str()
                .ok_or("Text parameter value must be a string.")?;
            let limit = max_length.unwrap_or(200).min(200);
            if raw.chars().count() > limit {
                return Err(format!("Text value may not exceed {limit} characters."));
            }
            if !allow_empty.unwrap_or(false) && raw.trim().is_empty() {
                return Err("Text value cannot be empty.".into());
            }
            validate_safe_css_scalar(raw)?;
            Ok(raw.to_owned())
        }
    }
}

fn format_number_with_unit(number: f64, unit: &str) -> String {
    let normalized = if number == -0.0 { 0.0 } else { number };
    let formatted = if (normalized.fract()).abs() < 1e-9 {
        format!("{}", normalized as i64)
    } else {
        let s = format!("{normalized:.4}");
        s.trim_end_matches('0').trim_end_matches('.').to_owned()
    };
    format!("{formatted}{unit}")
}

#[allow(dead_code)]
pub(crate) fn generate_snippet_override_css(
    manifest: &SnippetManifest,
    values: &Map<String, Value>,
) -> String {
    if manifest.parameters.is_empty() {
        return String::new();
    }
    let mut declarations = Vec::with_capacity(manifest.parameters.len());
    for param in &manifest.parameters {
        let css_value = values
            .get(param.id())
            .and_then(|val| validate_parameter_value(param, val).ok())
            .unwrap_or_else(|| {
                validate_parameter_value(param, &param.default_json_value())
                    .unwrap_or_else(|_| "initial".into())
            });
        declarations.push(format!("  {}: {};", param.css_var(), css_value));
    }
    format!(":root, :root[data-theme] {{\n{}\n}}", declarations.join("\n"))
}

pub(crate) fn unpack_velsnippet_bytes(
    bytes: &[u8],
) -> Result<(SnippetManifest, String, Option<Vec<u8>>), String> {
    if bytes.is_empty() || bytes.len() as u64 > MAX_VELSNIPPET_BYTES {
        return Err("Snippet package exceeds the 10 MB limit or is empty.".into());
    }
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|error| format!("Invalid .velsnippet ZIP: {error}"))?;
    if archive.len() == 0 || archive.len() > MAX_VELSNIPPET_ENTRIES {
        return Err("Snippet package has an invalid number of entries.".into());
    }
    let mut files = BTreeMap::new();
    let mut total = 0u64;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|error| error.to_string())?;
        let name = entry.name().to_owned();
        if entry.is_dir() {
            return Err("Snippet packages may not contain subdirectories.".into());
        }
        if entry.enclosed_name().is_none()
            || !matches!(
                name.as_str(),
                "manifest.json" | "snippet.css" | "preview.png" | "README.md"
            )
        {
            return Err(format!("Unexpected snippet package file: {name}"));
        }
        if entry
            .unix_mode()
            .map(|mode| mode & 0o170000 == 0o120000)
            .unwrap_or(false)
        {
            return Err("Snippet packages may not contain symbolic links.".into());
        }
        let declared = entry.size();
        if declared > MAX_VELSNIPPET_UNPACKED_BYTES {
            return Err("Snippet package contains an oversized file.".into());
        }
        total = total
            .checked_add(declared)
            .ok_or("Snippet package size overflow.")?;
        if total > MAX_VELSNIPPET_UNPACKED_BYTES {
            return Err("Snippet package exceeds the 16 MB unpacked limit.".into());
        }
        let mut contents = Vec::with_capacity(declared as usize);
        entry
            .read_to_end(&mut contents)
            .map_err(|error| format!("Unable to read snippet package entry: {error}"))?;
        if contents.len() as u64 != declared {
            return Err("Snippet package entry size did not match its directory record.".into());
        }
        if files.insert(name, contents).is_some() {
            return Err("Snippet package contains duplicate paths.".into());
        }
    }
    let manifest: SnippetManifest = serde_json::from_slice(
        files
            .get("manifest.json")
            .ok_or("Snippet package is missing manifest.json.")?,
    )
    .map_err(|error| format!("Invalid snippet manifest: {error}"))?;
    validate_snippet_manifest(&manifest)?;
    let css_bytes = files
        .get("snippet.css")
        .ok_or("Snippet package is missing snippet.css.")?;
    crate::themes::validate_snippet_bytes(css_bytes)?;
    let css = String::from_utf8(css_bytes.clone()).map_err(|_| "snippet.css must be UTF-8.")?;
    let preview = if let Some(preview_name) = &manifest.preview {
        let preview_bytes = files
            .get(preview_name)
            .ok_or("Declared preview.png is missing from snippet package.")?;
        if preview_bytes.len() > MAX_SNIPPET_PREVIEW_BYTES
            || !preview_bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        {
            return Err("preview.png is invalid or exceeds the 5 MB preview limit.".into());
        }
        Some(preview_bytes.clone())
    } else {
        None
    };
    Ok((manifest, css, preview))
}

pub(crate) fn pack_velsnippet_bytes(
    manifest: &SnippetManifest,
    css: &str,
    preview: Option<&[u8]>,
) -> Result<Vec<u8>, String> {
    validate_snippet_manifest(manifest)?;
    crate::themes::validate_snippet_bytes(css.as_bytes())?;
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let options = SimpleFileOptions::default();
        zip.start_file("manifest.json", options)
            .map_err(|error| error.to_string())?;
        let manifest_json = serde_json::to_vec_pretty(manifest).map_err(|e| e.to_string())?;
        zip.write_all(&manifest_json).map_err(|e| e.to_string())?;
        zip.start_file("snippet.css", options)
            .map_err(|error| error.to_string())?;
        zip.write_all(css.as_bytes()).map_err(|e| e.to_string())?;
        if let Some(preview_bytes) = preview {
            zip.start_file("preview.png", options)
                .map_err(|error| error.to_string())?;
            zip.write_all(preview_bytes).map_err(|e| e.to_string())?;
        }
        zip.finish().map_err(|error| error.to_string())?;
    }
    Ok(cursor.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_manifest() -> SnippetManifest {
        SnippetManifest {
            format_version: 1,
            id: "aqua-accent".into(),
            name: "Aqua Accent".into(),
            author: "Vellum Community".into(),
            version: "1.0.0".into(),
            description: "Customize Aqua accent".into(),
            stylesheet: "snippet.css".into(),
            preview: None,
            sections: vec![SnippetSection {
                id: "colors".into(),
                label: "Colors".into(),
                description: None,
            }],
            parameters: vec![
                SnippetParameter::Color {
                    id: "accent".into(),
                    css_var: "--bm-accent-hex".into(),
                    label: "Accent color".into(),
                    description: None,
                    section: Some("colors".into()),
                    default: "#216ac1".into(),
                },
                SnippetParameter::Range {
                    id: "radius".into(),
                    css_var: "--dashboard-widget-radius".into(),
                    label: "Corner radius".into(),
                    description: None,
                    section: None,
                    default: 7.0,
                    min: 0.0,
                    max: 24.0,
                    step: 1.0,
                    unit: "px".into(),
                },
                SnippetParameter::Boolean {
                    id: "gloss".into(),
                    css_var: "--bm-gloss".into(),
                    label: "Aqua gloss".into(),
                    description: None,
                    section: None,
                    default: true,
                    true_value: Some("1".into()),
                    false_value: Some("0".into()),
                },
                SnippetParameter::Select {
                    id: "shadow".into(),
                    css_var: "--widget-shadow".into(),
                    label: "Shadow".into(),
                    description: None,
                    section: None,
                    default: "0 2px 5px #0002".into(),
                    options: vec![
                        SnippetSelectOption {
                            value: "none".into(),
                            label: "None".into(),
                        },
                        SnippetSelectOption {
                            value: "0 2px 5px #0002".into(),
                            label: "Subtle".into(),
                        },
                    ],
                },
                SnippetParameter::Text {
                    id: "badge".into(),
                    css_var: "--badge-font".into(),
                    label: "Font".into(),
                    description: None,
                    section: None,
                    default: "Inter".into(),
                    max_length: Some(40),
                    allow_empty: Some(false),
                },
            ],
        }
    }

    #[test]
    fn validates_manifest_and_generates_override_css_safely() {
        let manifest = sample_manifest();
        validate_snippet_manifest(&manifest).unwrap();

        let mut values = Map::new();
        values.insert("accent".into(), Value::String("#ABC".into()));
        values.insert("radius".into(), serde_json::json!(12));
        values.insert("gloss".into(), Value::Bool(false));
        values.insert("removed-param".into(), Value::String("ignored".into()));
        // Out-of-bounds value falls back safely to default (7px)
        values.insert("radius".into(), serde_json::json!(12));

        let css = generate_snippet_override_css(&manifest, &values);
        assert!(css.contains("--bm-accent-hex: #aabbcc;"));
        assert!(css.contains("--dashboard-widget-radius: 12px;"));
        assert!(css.contains("--bm-gloss: 0;"));
        assert!(!css.contains("removed-param"));
    }

    #[test]
    fn rejects_malicious_parameter_values_and_falls_back_on_incompatible_updates() {
        let manifest = sample_manifest();
        assert!(
            validate_parameter_value(
                &manifest.parameters[0],
                &Value::String("#fff; } body { display: none".into()),
            )
            .is_err()
        );
        assert!(
            validate_parameter_value(
                &manifest.parameters[4],
                &Value::String("url(https://evil.example/x)".into()),
            )
            .is_err()
        );
        assert!(
            validate_parameter_value(
                &manifest.parameters[1],
                &serde_json::json!(999),
            )
            .is_err()
        );

        let mut bad_values = Map::new();
        bad_values.insert("radius".into(), serde_json::json!(999));
        bad_values.insert("badge".into(), Value::String("x; @import url(a)".into()));
        let css = generate_snippet_override_css(&manifest, &bad_values);
        assert!(css.contains("--dashboard-widget-radius: 7px;"));
        assert!(css.contains("--badge-font: Inter;"));
    }

    #[test]
    fn packs_and_unpacks_velsnippet_archives() {
        let manifest = sample_manifest();
        let raw_css = ".nav-row.is-active { background: var(--bm-accent-hex); }";
        let bytes = pack_velsnippet_bytes(&manifest, raw_css, None).unwrap();
        let (unpacked, css, preview) = unpack_velsnippet_bytes(&bytes).unwrap();
        assert_eq!(unpacked, manifest);
        assert_eq!(css, raw_css);
        assert!(preview.is_none());
    }
}
