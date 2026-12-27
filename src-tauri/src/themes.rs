use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};
use tauri::{AppHandle, Manager};
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

const MAX_PACKAGE_BYTES: u64 = 50 * 1024 * 1024;
const MAX_UNPACKED_BYTES: u64 = 100 * 1024 * 1024;
const MAX_ENTRY_BYTES: u64 = 20 * 1024 * 1024;
const MAX_PREVIEW_BYTES: usize = 5 * 1024 * 1024;
const MAX_SNIPPET_BYTES: u64 = 2 * 1024 * 1024;
const MAX_ENTRIES: usize = 128;
const THEME_API_VERSION: &str = "1";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeManifest {
    pub format_version: u32,
    pub id: String,
    pub name: String,
    pub author: String,
    pub theme_version: String,
    pub compatible_theme_api_version: String,
    #[serde(default)]
    pub description: String,
    pub stylesheet: String,
    #[serde(default)]
    pub preview: Option<String>,
    #[serde(default)]
    pub background_image: Option<String>,
    #[serde(default)]
    pub color_modes: Vec<String>,
    #[serde(default)]
    pub assets: Vec<String>,
    #[serde(default)]
    pub branding: Option<serde_json::Value>,
    #[serde(default)]
    pub appearance_defaults: Option<serde_json::Value>,
    #[serde(default)]
    pub layout: Option<ThemeVisualLayout>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeVisualLayout {
    #[serde(default)]
    pub wallpaper: Option<ThemeWallpaperLayout>,
    #[serde(default)]
    pub logo: Option<ThemeLogoLayout>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeWallpaperLayout {
    #[serde(default)]
    pub position_x: Option<f32>,
    #[serde(default)]
    pub position_y: Option<f32>,
    #[serde(default)]
    pub size: Option<String>,
    #[serde(default)]
    pub repeat: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeLogoLayout {
    #[serde(default)]
    pub size: Option<u16>,
    #[serde(default)]
    pub max_height: Option<u16>,
    #[serde(default)]
    pub object_fit: Option<String>,
    #[serde(default)]
    pub padding: Option<u16>,
    #[serde(default)]
    pub offset_x: Option<i16>,
    #[serde(default)]
    pub offset_y: Option<i16>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledTheme {
    pub manifest: ThemeManifest,
    pub directory: String,
    pub has_scheme: bool,
    pub preview_revision: Option<String>,
    pub stylesheet_revision: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemePackageInfo {
    pub manifest: ThemeManifest,
    pub has_scheme: bool,
    pub preview_image: Option<Vec<u8>>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserCssSnippet {
    pub id: String,
    pub file_name: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manifest: Option<crate::snippet_config::SnippetManifest>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_image: Option<Vec<u8>>,
}

fn themes_root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .try_state::<crate::library_root::LibraryRoot>()
        .ok_or("Library root is not initialized.")?
        .themes())
}

fn snippets_root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .try_state::<crate::library_root::LibraryRoot>()
        .ok_or("Library root is not initialized.")?
        .snippets())
}

pub(crate) fn initialize_directories(
    root: &crate::library_root::LibraryRoot,
    gate: &crate::backup_foundation::WriterGate,
) -> Result<(), String> {
    let _permit = gate.writer().map_err(str::to_owned)?;
    fs::create_dir_all(root.themes()).map_err(|e| e.to_string())?;
    fs::create_dir_all(root.snippets()).map_err(|e| e.to_string())
}

fn validate_export_destination(
    root: &crate::library_root::LibraryRoot,
    destination: &Path,
) -> Result<(), String> {
    let library = fs::canonicalize(root.path()).map_err(|e| e.to_string())?;
    let parent = destination
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let parent = fs::canonicalize(parent).map_err(|e| e.to_string())?;
    if parent.starts_with(&library) {
        return Err("Theme exports cannot be written inside the managed library.".into());
    }
    if let Ok(metadata) = fs::symlink_metadata(destination)
        && metadata.file_type().is_symlink() {
            return Err("Theme export destination cannot be a symbolic link.".into());
        }
    Ok(())
}

struct ExportStaging(PathBuf);
impl Drop for ExportStaging {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
fn create_export_staging(destination: &Path) -> Result<(ExportStaging, File), String> {
    let parent = destination
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let path = parent.join(format!(".vellum-theme-export-{}", uuid::Uuid::new_v4()));
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    Ok((ExportStaging(path), file))
}

fn validate_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || id == "vellum-default"
        || id.len() > 80
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    {
        return Err("Theme ID must contain only lowercase letters, digits, and hyphens.".into());
    }
    Ok(())
}

pub(crate) fn validate_manifest(manifest: &ThemeManifest) -> Result<(), String> {
    if manifest.format_version != 1 {
        return Err("Unsupported .veltheme format version.".into());
    }
    validate_id(&manifest.id)?;
    if manifest.name.trim().is_empty()
        || manifest.name.len() > 120
        || manifest.author.trim().is_empty()
        || manifest.author.len() > 120
    {
        return Err("Theme name or author is invalid.".into());
    }
    if manifest.theme_version.len() > 40
        || manifest.compatible_theme_api_version != THEME_API_VERSION
    {
        return Err("Theme API version is not supported by this Vellum release.".into());
    }
    if manifest.stylesheet != "theme.css" {
        return Err("Theme stylesheet must be theme.css at the package root.".into());
    }
    if let Some(preview) = &manifest.preview
        && preview != "preview.png" {
            return Err("Theme preview must be preview.png at the package root.".into());
        }
    if manifest
        .color_modes
        .iter()
        .any(|mode| !["light", "dark", "system"].contains(&mode.as_str()))
    {
        return Err("Theme declares an unsupported color mode.".into());
    }
    if let Some(image) = &manifest.background_image
        && (!image.starts_with("assets/") || !manifest.assets.iter().any(|asset| asset == image)) {
            return Err("Theme wallpaper must reference a declared local asset.".into());
        }
    if let Some(branding) = &manifest.branding
        && let Some(logo) = branding.get("logo").and_then(serde_json::Value::as_str)
            && (!logo.starts_with("assets/") || !manifest.assets.iter().any(|asset| asset == logo)) {
                return Err("Theme logo must reference a declared local asset.".into());
            }
    if let Some(layout) = &manifest.layout {
        if let Some(wallpaper) = &layout.wallpaper {
            for position in [wallpaper.position_x, wallpaper.position_y]
                .into_iter()
                .flatten()
            {
                if !position.is_finite() || !(0.0..=100.0).contains(&position) {
                    return Err("Wallpaper position must be between 0 and 100 percent.".into());
                }
            }
            if wallpaper
                .size
                .as_deref()
                .is_some_and(|size| !valid_wallpaper_size(size))
            {
                return Err("Wallpaper size is invalid.".into());
            }
            if wallpaper.repeat.as_deref().is_some_and(|repeat| {
                ![
                    "repeat",
                    "repeat-x",
                    "repeat-y",
                    "no-repeat",
                    "space",
                    "round",
                ]
                .contains(&repeat)
            }) {
                return Err("Wallpaper repeat mode is invalid.".into());
            }
        }
        if let Some(logo) = &layout.logo {
            if [logo.size, logo.max_height]
                .into_iter()
                .flatten()
                .any(|value| value == 0 || value > 512)
            {
                return Err("Theme logo dimensions must be between 1 and 512 pixels.".into());
            }
            if logo.padding.is_some_and(|value| value > 128) {
                return Err("Theme logo padding may not exceed 128 pixels.".into());
            }
            if [logo.offset_x, logo.offset_y]
                .into_iter()
                .flatten()
                .any(|value| !(-256..=256).contains(&value))
            {
                return Err("Theme logo offsets must be between -256 and 256 pixels.".into());
            }
            if logo.object_fit.as_deref().is_some_and(|fit| {
                !["contain", "cover", "fill", "none", "scale-down"].contains(&fit)
            }) {
                return Err("Theme logo object-fit mode is invalid.".into());
            }
        }
    }
    Ok(())
}

fn valid_wallpaper_size(value: &str) -> bool {
    if ["cover", "contain", "auto"].contains(&value) {
        return true;
    }
    let tokens: Vec<_> = value.split_ascii_whitespace().collect();
    !tokens.is_empty()
        && tokens.len() <= 2
        && tokens.iter().all(|token| {
            if *token == "auto" {
                return true;
            }
            let unit = ["px", "%", "vw", "vh"]
                .iter()
                .find(|unit| token.ends_with(**unit));
            let Some(unit) = unit else { return false };
            token
                .strip_suffix(*unit)
                .and_then(|number| number.parse::<f32>().ok())
                .is_some_and(|number| number.is_finite() && (0.0..=4000.0).contains(&number))
        })
}

fn valid_archive_path(name: &str) -> bool {
    if name.is_empty() || name.contains('\\') || name.starts_with('/') || name.contains(':') {
        return false;
    }
    Path::new(name)
        .components()
        .all(|component| matches!(component, Component::Normal(_)))
}

pub(crate) fn validate_css(css: &str, allowed_assets: &[String]) -> Result<(), String> {
    let mut sanitized = String::with_capacity(css.len());
    let mut chars = css.chars().peekable();
    let mut quote = None;
    while let Some(character) = chars.next() {
        if let Some(active_quote) = quote {
            sanitized.push(character);
            if character == active_quote {
                quote = None;
            }
        } else if character == '\'' || character == '"' {
            quote = Some(character);
            sanitized.push(character);
        } else if character == '/' && chars.peek() == Some(&'*') {
            chars.next();
            let mut closed = false;
            while let Some(comment_character) = chars.next() {
                if comment_character == '*' && chars.peek() == Some(&'/') {
                    chars.next();
                    closed = true;
                    break;
                }
            }
            if !closed {
                return Err("Theme CSS contains an unclosed comment.".into());
            }
            sanitized.push(' ');
        } else {
            sanitized.push(character);
        }
    }
    let css = sanitized.as_str();
    let lower = css.to_ascii_lowercase();
    if lower.contains("@import")
        || lower.contains("javascript:")
        || lower.contains("https:")
        || lower.contains("http:")
        || lower.contains("file:")
        || lower.contains("data:")
        || lower.contains("expression(")
        || css.contains('\\')
    {
        return Err(
            "Theme CSS may not import styles or load remote, script, or data resources.".into(),
        );
    }
    let bytes = css.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if bytes
            .get(index..index + 3)
            .is_some_and(|word| word.eq_ignore_ascii_case(b"url"))
        {
            let mut cursor = index + 3;
            while bytes.get(cursor).is_some_and(u8::is_ascii_whitespace) {
                cursor += 1;
            }
            if bytes.get(cursor) != Some(&b'(') {
                return Err("Unsupported CSS url token.".into());
            }
            cursor += 1;
            while bytes.get(cursor).is_some_and(u8::is_ascii_whitespace) {
                cursor += 1;
            }
            let quote = bytes
                .get(cursor)
                .copied()
                .filter(|byte| *byte == b'\'' || *byte == b'"');
            if quote.is_some() {
                cursor += 1;
            }
            let start = cursor;
            while let Some(byte) = bytes.get(cursor) {
                if Some(*byte) == quote || (quote.is_none() && *byte == b')') {
                    break;
                }
                cursor += 1;
            }
            if cursor >= bytes.len() {
                return Err("Malformed CSS url() reference.".into());
            }
            let value = css[start..cursor].trim();
            if !valid_archive_path(value) || !allowed_assets.iter().any(|asset| asset == value) {
                return Err("Theme CSS references an undeclared package asset.".into());
            }
            if quote.is_some() {
                cursor += 1;
                while bytes.get(cursor).is_some_and(u8::is_ascii_whitespace) {
                    cursor += 1;
                }
                if bytes.get(cursor) != Some(&b')') {
                    return Err("Malformed CSS url() reference.".into());
                }
            }
            index = cursor;
        }
        index += 1;
    }
    Ok(())
}

pub(crate) fn validate_asset(path: &str, bytes: &[u8]) -> Result<(), String> {
    let extension = Path::new(path)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match extension.as_str() {
        "png" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => Ok(()),
        "jpg" | "jpeg" if bytes.starts_with(&[0xff, 0xd8, 0xff]) => Ok(()),
        "webp" if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" => Ok(()),
        "svg" => {
            let svg = std::str::from_utf8(bytes)
                .map_err(|_| "SVG asset must be UTF-8.")?
                .to_ascii_lowercase()
                .replace("http://www.w3.org/2000/svg", "");
            if svg.contains("<script")
                || svg.contains("<foreignobject")
                || svg.contains("http:")
                || svg.contains("https:")
                || svg.contains("file:")
                || svg.contains("javascript:")
                || svg.contains("data:")
            {
                Err("SVG assets may not contain scripts or external resources.".into())
            } else {
                Ok(())
            }
        }
        "woff2" | "ttf" | "otf" => Ok(()),
        _ => Err(format!("Unsupported or invalid theme asset: {path}")),
    }
}

fn validate_scheme(value: &serde_json::Value) -> Result<(), String> {
    match value {
        serde_json::Value::Object(object) => {
            for (key, value) in object {
                let normalized = key.to_ascii_lowercase();
                if [
                    "path",
                    "filepath",
                    "resourceid",
                    "spaceid",
                    "noteid",
                    "documentid",
                    "taskid",
                    "eventid",
                ]
                .contains(&normalized.as_str())
                {
                    return Err(
                        "Configuration schemes may not contain resource IDs or machine paths."
                            .into(),
                    );
                }
                validate_scheme(value)?;
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                validate_scheme(item)?;
            }
        }
        serde_json::Value::String(text) => {
            let lower = text.to_ascii_lowercase();
            if text.starts_with('/')
                || text.starts_with('\\')
                || text.as_bytes().get(1) == Some(&b':')
                || lower.contains("file://")
            {
                return Err("Configuration schemes may not contain machine-specific paths.".into());
            }
        }
        _ => {}
    }
    Ok(())
}

fn unpack_package(path: &Path) -> Result<(ThemeManifest, BTreeMap<String, Vec<u8>>), String> {
    if path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.eq_ignore_ascii_case("veltheme"))
        != Some(true)
    {
        return Err("Choose a .veltheme package.".into());
    }
    let file =
        File::open(path).map_err(|error| format!("Unable to open theme package: {error}"))?;
    let size = file.metadata().map_err(|error| error.to_string())?.len();
    if size == 0 || size > MAX_PACKAGE_BYTES {
        return Err("Theme package exceeds the 50 MB limit or is empty.".into());
    }
    let mut archive =
        ZipArchive::new(file).map_err(|error| format!("Invalid theme ZIP: {error}"))?;
    if archive.is_empty() || archive.len() > MAX_ENTRIES {
        return Err("Theme package has an invalid number of entries.".into());
    }
    let mut files = BTreeMap::new();
    let mut total = 0u64;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|error| error.to_string())?;
        let name = entry.name().to_owned();
        if entry.is_dir() {
            if name != "assets/" {
                return Err("Theme packages may contain only the assets directory.".into());
            }
            continue;
        }
        if !valid_archive_path(&name) || entry.enclosed_name().is_none() {
            return Err("Theme package contains an unsafe path.".into());
        }
        if entry
            .unix_mode()
            .map(|mode| mode & 0o170000 == 0o120000)
            .unwrap_or(false)
        {
            return Err("Theme packages may not contain symbolic links.".into());
        }
        let allowed_root = matches!(
            name.as_str(),
            "manifest.json" | "theme.css" | "preview.png" | "scheme.json" | "README.md"
        );
        let allowed_asset = name
            .strip_prefix("assets/")
            .is_some_and(|asset| !asset.is_empty() && !asset.contains('/'));
        if !allowed_root && !allowed_asset {
            return Err(format!("Unexpected theme package file: {name}"));
        }
        let declared = entry.size();
        if declared > MAX_ENTRY_BYTES {
            return Err("Theme package contains an oversized file.".into());
        }
        if declared > 0 && entry.compressed_size() == 0 {
            return Err("Theme package contains an invalid compressed entry.".into());
        }
        total = total
            .checked_add(declared)
            .ok_or("Theme package size overflow.")?;
        if total > MAX_UNPACKED_BYTES
            || (entry.compressed_size() > 0
                && declared > entry.compressed_size().saturating_mul(200)
                && declared > 1024 * 1024)
        {
            return Err(
                "Theme package has an unsafe compression ratio or uncompressed size.".into(),
            );
        }
        let mut contents = Vec::with_capacity(declared as usize);
        entry
            .read_to_end(&mut contents)
            .map_err(|error| format!("Unable to read theme package entry: {error}"))?;
        if contents.len() as u64 != declared {
            return Err("Theme package entry size did not match its directory record.".into());
        }
        if files.insert(name, contents).is_some() {
            return Err("Theme package contains duplicate paths.".into());
        }
    }
    let manifest: ThemeManifest = serde_json::from_slice(
        files
            .get("manifest.json")
            .ok_or("Theme package is missing manifest.json.")?,
    )
    .map_err(|error| format!("Invalid theme manifest: {error}"))?;
    validate_manifest(&manifest)?;
    let css = std::str::from_utf8(
        files
            .get("theme.css")
            .ok_or("Theme package is missing theme.css.")?,
    )
    .map_err(|_| "theme.css must be UTF-8.")?;
    validate_css(css, &manifest.assets)?;
    if manifest.assets.iter().collect::<HashSet<_>>().len() != manifest.assets.len() {
        return Err("Theme manifest contains duplicate assets.".into());
    }
    for asset in &manifest.assets {
        if !asset.starts_with("assets/") || !valid_archive_path(asset) {
            return Err("Theme asset path is invalid.".into());
        }
        validate_asset(
            asset,
            files
                .get(asset)
                .ok_or_else(|| format!("Missing declared theme asset: {asset}"))?,
        )?;
    }
    if let Some(preview) = &manifest.preview
        && !files.get(preview).is_some_and(|bytes| {
            bytes.len() <= MAX_PREVIEW_BYTES && bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        }) {
            return Err(
                "preview.png is missing, invalid, or exceeds the 5 MB preview limit.".into(),
            );
        }
    if let Some(scheme) = files.get("scheme.json") {
        let value: serde_json::Value =
            serde_json::from_slice(scheme).map_err(|_| "scheme.json is invalid JSON.")?;
        if value.to_string().len() > 1024 * 1024 {
            return Err("Configuration scheme exceeds the 1 MB limit.".into());
        }
        validate_scheme(&value)?;
    }
    Ok((manifest, files))
}

pub fn list_user_themes(app: &AppHandle) -> Result<Vec<InstalledTheme>, String> {
    let root = themes_root(app)?;
    list_user_themes_in(&root)
}

fn is_css_ident_char(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'
}

/// Strips `!important` annotations from CSS outside of string literals and comments
/// so community themes cannot override user CSS snippets via `!important`.
pub(crate) fn strip_css_important(css: &str) -> String {
    let bytes = css.as_bytes();
    let mut out = String::with_capacity(css.len());
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        // String literal ('...' or "...")
        if b == b'\'' || b == b'"' {
            let quote = b;
            let start = i;
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    i += 2;
                    continue;
                }
                if bytes[i] == quote {
                    i += 1;
                    break;
                }
                i += 1;
            }
            out.push_str(&css[start..i]);
            continue;
        }
        // Comment (/* ... */)
        if b == b'/' && bytes.get(i + 1) == Some(&b'*') {
            let start = i;
            i += 2;
            while i < bytes.len() {
                if bytes[i] == b'*' && bytes.get(i + 1) == Some(&b'/') {
                    i += 2;
                    break;
                }
                i += 1;
            }
            out.push_str(&css[start..i]);
            continue;
        }
        // Potential `!important`
        if b == b'!' {
            let mut cursor = i + 1;
            loop {
                while cursor < bytes.len()
                    && matches!(bytes[cursor], b' ' | b'\t' | b'\n' | b'\r' | 0x0C)
                {
                    cursor += 1;
                }
                if bytes.get(cursor) == Some(&b'/') && bytes.get(cursor + 1) == Some(&b'*') {
                    cursor += 2;
                    while cursor < bytes.len() {
                        if bytes[cursor] == b'*' && bytes.get(cursor + 1) == Some(&b'/') {
                            cursor += 2;
                            break;
                        }
                        cursor += 1;
                    }
                    continue;
                }
                break;
            }
            if bytes
                .get(cursor..cursor + 9)
                .is_some_and(|word| word.eq_ignore_ascii_case(b"important"))
                && !bytes
                    .get(cursor + 9)
                    .copied()
                    .is_some_and(is_css_ident_char)
            {
                i = cursor + 9;
                continue;
            }
        }
        let ch = css[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

pub fn read_installed_theme_css(app: &AppHandle, id: String) -> Result<String, String> {
    let root = themes_root(app)?;
    read_installed_theme_css_in(&root, &id)
}

pub(crate) fn read_installed_theme_css_in(root: &Path, id: &str) -> Result<String, String> {
    validate_id(id)?;
    let theme_dir = root.join(id);
    let manifest_bytes = fs::read(theme_dir.join("manifest.json"))
        .map_err(|error| format!("Unable to read theme manifest: {error}"))?;
    let manifest: ThemeManifest = serde_json::from_slice(&manifest_bytes)
        .map_err(|error| format!("Invalid theme manifest: {error}"))?;
    validate_manifest(&manifest)?;
    let css = fs::read_to_string(theme_dir.join(&manifest.stylesheet))
        .map_err(|error| format!("Unable to read theme stylesheet: {error}"))?;
    validate_css(&css, &manifest.assets)?;
    Ok(strip_css_important(&css))
}

pub(crate) fn list_user_themes_in(root: &Path) -> Result<Vec<InstalledTheme>, String> {
    if !root.exists() {
        #[cfg(debug_assertions)]
        eprintln!("[theme-discovery] themes root does not exist");
        return Ok(Vec::new());
    }
    let mut themes = Vec::new();
    for entry in fs::read_dir(root).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        if !entry
            .file_type()
            .map_err(|error| error.to_string())?
            .is_dir()
        {
            continue;
        }
        let dir_name = entry.file_name();
        let dir_label = dir_name.to_string_lossy();
        if dir_label.starts_with('.') || dir_label == "backgrounds" {
            continue;
        }
        let manifest_path = entry.path().join("manifest.json");
        let bytes = match fs::read(&manifest_path) {
            Ok(bytes) => bytes,
            Err(error) => {
                #[cfg(debug_assertions)]
                eprintln!("[theme-discovery] skipping dir={} missing manifest.json ({error})", dir_label);
                let _ = error;
                continue;
            }
        };
        let manifest = match serde_json::from_slice::<ThemeManifest>(&bytes) {
            Ok(manifest) => manifest,
            Err(error) => {
                #[cfg(debug_assertions)]
                eprintln!("[theme-discovery] skipping dir={} invalid manifest.json ({error})", dir_label);
                let _ = error;
                continue;
            }
        };
        if let Err(error) = validate_manifest(&manifest) {
            #[cfg(debug_assertions)]
            eprintln!("[theme-discovery] skipping id={} invalid manifest ({error})", manifest.id);
            let _ = error;
            continue;
        }
        let css_path = entry.path().join(&manifest.stylesheet);
        let css = match fs::read_to_string(&css_path) {
            Ok(css) => css,
            Err(error) => {
                #[cfg(debug_assertions)]
                eprintln!("[theme-discovery] skipping id={} missing stylesheet ({error})", manifest.id);
                let _ = error;
                continue;
            }
        };
        if let Err(error) = validate_css(&css, &manifest.assets) {
            #[cfg(debug_assertions)]
            eprintln!("[theme-discovery] skipping id={} invalid css ({error})", manifest.id);
            let _ = error;
            continue;
        }
        let mut invalid_asset = None;
        for asset in &manifest.assets {
            let asset_result = fs::read(entry.path().join(asset))
                .map_err(|error| error.to_string())
                .and_then(|bytes| validate_asset(asset, &bytes));
            if let Err(error) = asset_result {
                invalid_asset = Some((asset.as_str(), error));
                break;
            }
        }
        if let Some((asset, error)) = invalid_asset {
            #[cfg(debug_assertions)]
            eprintln!("[theme-discovery] skipping id={} invalid asset={asset} ({error})", manifest.id);
            let _ = (asset, error);
            continue;
        }
        let preview_revision = manifest
            .preview
            .as_ref()
            .and_then(|preview| fs::read(entry.path().join(preview)).ok())
            .filter(|bytes| {
                bytes.len() <= MAX_PREVIEW_BYTES && bytes.starts_with(b"\x89PNG\r\n\x1a\n")
            })
            .map(|bytes| format!("{:x}", Sha256::digest(bytes)));
        let stylesheet_revision = Some(format!("{:x}", Sha256::digest(css.as_bytes())));
        themes.push(InstalledTheme {
            has_scheme: entry.path().join("scheme.json").is_file(),
            manifest,
            directory: entry.path().to_string_lossy().into_owned(),
            preview_revision,
            stylesheet_revision,
        });
    }
    themes.sort_by(|left, right| {
        left.manifest
            .name
            .to_ascii_lowercase()
            .cmp(&right.manifest.name.to_ascii_lowercase())
            .then_with(|| left.manifest.id.cmp(&right.manifest.id))
    });
    #[cfg(debug_assertions)]
    eprintln!(
        "[theme-discovery] loaded count={} ids={:?}",
        themes.len(),
        themes.iter().map(|theme| theme.manifest.id.as_str()).collect::<Vec<_>>()
    );
    Ok(themes)
}

fn is_velsnippet_id(id: &str) -> bool {
    Path::new(id)
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.eq_ignore_ascii_case("velsnippet"))
        == Some(true)
}

pub(crate) fn validate_snippet_id(id: &str) -> Result<(), String> {
    let path = Path::new(id);
    let valid_ext = path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| {
            extension.eq_ignore_ascii_case("css") || extension.eq_ignore_ascii_case("velsnippet")
        })
        == Some(true);
    if id.is_empty()
        || id.len() > 240
        || id.contains('/')
        || id.contains('\\')
        || id.contains(':')
        || path.components().count() != 1
        || path.file_name().and_then(|name| name.to_str()) != Some(id)
        || !valid_ext
    {
        return Err("CSS snippet filename is invalid.".into());
    }
    Ok(())
}

pub(crate) fn validate_snippet_bytes(bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() || bytes.len() as u64 > MAX_SNIPPET_BYTES {
        return Err("CSS snippet must be between 1 byte and 2 MB.".into());
    }
    let css = std::str::from_utf8(bytes).map_err(|_| "CSS snippet must be UTF-8.")?;
    if css.contains("/*") || css.contains("*/") {
        return Err("CSS snippets may not contain comments.".into());
    }
    validate_css(css, &[])
        .map_err(|_| "CSS snippet contains a blocked import or external resource reference.".into())
}

pub(crate) fn validate_snippet_file_bytes(id: &str, bytes: &[u8]) -> Result<(), String> {
    validate_snippet_id(id)?;
    if is_velsnippet_id(id) {
        crate::snippet_config::unpack_velsnippet_bytes(bytes).map(|_| ())
    } else {
        validate_snippet_bytes(bytes)
    }
}

pub fn list_user_css_snippets(app: &AppHandle) -> Result<Vec<UserCssSnippet>, String> {
    let root = snippets_root(app)?;
    list_user_css_snippets_in(&root)
}

pub(crate) fn list_user_css_snippets_in(root: &Path) -> Result<Vec<UserCssSnippet>, String> {
    if !root.exists() {
        return Ok(Vec::new());
    }
    let mut snippets = Vec::new();
    for entry in fs::read_dir(root).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        if !entry
            .file_type()
            .map_err(|error| error.to_string())?
            .is_file()
        {
            continue;
        }
        let Some(file_name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if validate_snippet_id(&file_name).is_err() {
            continue;
        }
        let Ok(bytes) = fs::read(entry.path()) else {
            continue;
        };
        if is_velsnippet_id(&file_name) {
            if let Ok((manifest, _css, preview_image)) =
                crate::snippet_config::unpack_velsnippet_bytes(&bytes)
            {
                snippets.push(UserCssSnippet {
                    id: file_name.clone(),
                    file_name,
                    kind: "velsnippet".into(),
                    manifest: Some(manifest),
                    preview_image,
                });
            }
        } else if validate_snippet_bytes(&bytes).is_ok() {
            snippets.push(UserCssSnippet {
                id: file_name.clone(),
                file_name,
                kind: "css".into(),
                manifest: None,
                preview_image: None,
            });
        }
    }
    snippets.sort_by(|left, right| {
        left.file_name
            .to_lowercase()
            .cmp(&right.file_name.to_lowercase())
    });
    Ok(snippets)
}

pub(crate) fn import_user_css_snippet(
    root: &crate::library_root::LibraryRoot,
    gate: &crate::backup_foundation::WriterGate,
    source: String,
) -> Result<UserCssSnippet, String> {
    let _permit = gate.writer().map_err(str::to_owned)?;
    let source = PathBuf::from(source);
    let extension = source
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if extension != "css" && extension != "velsnippet" {
        return Err("Choose a .css or .velsnippet file.".into());
    }
    let metadata = fs::symlink_metadata(&source)
        .map_err(|error| format!("Unable to inspect CSS snippet: {error}"))?;
    if !metadata.file_type().is_file() {
        return Err("CSS snippet must be a regular file.".into());
    }
    let max_bytes = if extension == "velsnippet" {
        crate::snippet_config::MAX_VELSNIPPET_BYTES
    } else {
        MAX_SNIPPET_BYTES
    };
    if metadata.len() == 0 || metadata.len() > max_bytes {
        return Err("Snippet file is empty or exceeds the size limit.".into());
    }
    let bytes =
        fs::read(&source).map_err(|error| format!("Unable to read CSS snippet: {error}"))?;
    let (kind, manifest, preview_image) = if extension == "velsnippet" {
        let (manifest, _css, preview) = crate::snippet_config::unpack_velsnippet_bytes(&bytes)?;
        ("velsnippet".to_owned(), Some(manifest), preview)
    } else {
        validate_snippet_bytes(&bytes)?;
        ("css".to_owned(), None, None)
    };
    let original_name = source
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Snippet filename is not valid UTF-8.")?;
    let root = root.snippets();
    let candidate = if !root.join(original_name).exists() {
        original_name.to_owned()
    } else {
        let path = Path::new(original_name);
        let stem = path
            .file_stem()
            .and_then(|name| name.to_str())
            .ok_or("Snippet filename is invalid.")?;
        let extension = path
            .extension()
            .and_then(|name| name.to_str())
            .ok_or("Snippet filename is invalid.")?;
        let mut suffix = 2;
        loop {
            let name = format!("{stem} ({suffix}).{extension}");
            if !root.join(&name).exists() {
                break name;
            }
            suffix += 1;
            if suffix > 10_000 {
                return Err("Unable to choose an unused snippet filename.".into());
            }
        }
    };
    let destination = root.join(&candidate);
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&destination)
        .map_err(|error| format!("Unable to install CSS snippet: {error}"))?;
    file.write_all(&bytes)
        .map_err(|error| format!("Unable to install CSS snippet: {error}"))?;
    Ok(UserCssSnippet {
        id: candidate.clone(),
        file_name: candidate,
        kind,
        manifest,
        preview_image,
    })
}

pub fn read_user_css_snippet(app: &AppHandle, id: String) -> Result<String, String> {
    let root = snippets_root(app)?;
    read_user_css_snippet_in(&root, &id)
}

pub(crate) fn read_user_css_snippet_in(root: &Path, id: &str) -> Result<String, String> {
    validate_snippet_id(id)?;
    let path = root.join(id);
    let metadata = fs::symlink_metadata(&path)
        .map_err(|error| format!("Unable to read CSS snippet: {error}"))?;
    let max_bytes = if is_velsnippet_id(id) {
        crate::snippet_config::MAX_VELSNIPPET_BYTES
    } else {
        MAX_SNIPPET_BYTES
    };
    if !metadata.file_type().is_file() || metadata.len() == 0 || metadata.len() > max_bytes {
        return Err("CSS snippet is missing, invalid, or exceeds the size limit.".into());
    }
    let bytes = fs::read(path).map_err(|error| format!("Unable to read CSS snippet: {error}"))?;
    if is_velsnippet_id(id) {
        let (_manifest, css, _preview) = crate::snippet_config::unpack_velsnippet_bytes(&bytes)?;
        Ok(css)
    } else {
        validate_snippet_bytes(&bytes)?;
        String::from_utf8(bytes).map_err(|_| "CSS snippet must be UTF-8.".into())
    }
}

pub(crate) fn export_user_css_snippet(
    root: &crate::library_root::LibraryRoot,
    id: String,
    destination: String,
    values: Option<serde_json::Map<String, serde_json::Value>>,
) -> Result<(), String> {
    validate_snippet_id(&id)?;
    let destination = PathBuf::from(destination);
    validate_export_destination(root, &destination)?;
    let source = root.snippets().join(&id);
    let bytes = fs::read(&source).map_err(|error| format!("Unable to read snippet: {error}"))?;
    let payload = if is_velsnippet_id(&id) {
        let (mut manifest, css, preview) = crate::snippet_config::unpack_velsnippet_bytes(&bytes)?;
        if let Some(custom_values) = values {
            manifest.parameters = manifest
                .parameters
                .iter()
                .map(|param| {
                    if let Some(val) = custom_values.get(param.id()) {
                        param.with_default(val).unwrap_or_else(|_| param.clone())
                    } else {
                        param.clone()
                    }
                })
                .collect();
        }
        crate::snippet_config::pack_velsnippet_bytes(&manifest, &css, preview.as_deref())?
    } else {
        validate_snippet_bytes(&bytes)?;
        bytes
    };
    let (staging, mut file) = create_export_staging(&destination)?;
    file.write_all(&payload).map_err(|error| error.to_string())?;
    file.flush().map_err(|error| error.to_string())?;
    drop(file);
    fs::rename(&staging.0, &destination).map_err(|error| error.to_string())
}

pub(crate) fn remove_user_css_snippet(
    root: &crate::library_root::LibraryRoot,
    gate: &crate::backup_foundation::WriterGate,
    id: String,
) -> Result<(), String> {
    let _permit = gate.writer().map_err(str::to_owned)?;
    validate_snippet_id(&id)?;
    let path = root.snippets().join(id);
    let metadata = fs::symlink_metadata(&path)
        .map_err(|error| format!("Unable to inspect CSS snippet: {error}"))?;
    if !metadata.file_type().is_file() {
        return Err("CSS snippet is not a regular file.".into());
    }
    fs::remove_file(path).map_err(|error| format!("Unable to remove CSS snippet: {error}"))
}

pub fn user_css_snippets_directory(app: &AppHandle) -> Result<PathBuf, String> {
    snippets_root(app)
}

pub fn inspect_theme_package(path: String) -> Result<ThemePackageInfo, String> {
    let (manifest, files) = unpack_package(Path::new(&path))?;
    let preview_image = manifest
        .preview
        .as_ref()
        .and_then(|path| files.get(path).cloned());
    Ok(ThemePackageInfo {
        manifest,
        has_scheme: files.contains_key("scheme.json"),
        preview_image,
    })
}

pub(crate) fn install_theme(
    library: &crate::library_root::LibraryRoot,
    gate: &crate::backup_foundation::WriterGate,
    source: String,
    replace: bool,
    import_scheme: bool,
) -> Result<ThemeManifest, String> {
    let _permit = gate.writer().map_err(str::to_owned)?;
    let (manifest, files) = unpack_package(Path::new(&source))?;
    let imported_scheme = if import_scheme { files.get("scheme.json").map(|bytes| crate::configuration_schemes::validate_theme_scheme(bytes)).transpose()? } else { None };
    let root = library.themes();
    let destination = root.join(&manifest.id);
    if destination.exists() && !replace {
        return Err("A theme with this ID is already installed. Confirm replacement first.".into());
    }
    let staging = root.join(format!(".install-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&staging).map_err(|error| error.to_string())?;
    let backup = root.join(format!(".backup-{}-{}", manifest.id, uuid::Uuid::new_v4()));
    let result = (|| {
        for (relative, bytes) in &files {
            let target = staging.join(relative);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            let mut output = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(target)
                .map_err(|error| error.to_string())?;
            output.write_all(bytes).map_err(|error| error.to_string())?;
        }
        if destination.exists() {
            fs::rename(&destination, &backup).map_err(|error| error.to_string())?;
        }
        if let Err(error) = fs::rename(&staging, &destination) {
            if backup.exists() {
                let _ = fs::rename(&backup, &destination);
            }
            return Err(error.to_string());
        }
        if backup.exists() {
            fs::remove_dir_all(&backup).map_err(|error| error.to_string())?;
        }
        Ok::<(), String>(())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&staging);
        if backup.exists() && !destination.exists() {
            let _ = fs::rename(&backup, &destination);
        }
    }
    result?;
    if let Some(scheme) = imported_scheme { crate::configuration_schemes::store_theme_scheme(library, scheme)?; }
    Ok(manifest)
}

pub(crate) fn remove_theme(
    library: &crate::library_root::LibraryRoot,
    gate: &crate::backup_foundation::WriterGate,
    id: String,
) -> Result<(), String> {
    let _permit = gate.writer().map_err(str::to_owned)?;
    validate_id(&id)?;
    let destination = library.themes().join(id);
    if destination.exists() {
        fs::remove_dir_all(destination).map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub fn export_theme(app: &AppHandle, id: String, destination: String) -> Result<(), String> {
    validate_id(&id)?;
    let root = themes_root(app)?.join(id);
    let manifest_path = root.join("manifest.json");
    let manifest: ThemeManifest =
        serde_json::from_slice(&fs::read(manifest_path).map_err(|error| error.to_string())?)
            .map_err(|error| error.to_string())?;
    validate_manifest(&manifest)?;
    let output_path = PathBuf::from(destination);
    if output_path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.eq_ignore_ascii_case("veltheme"))
        != Some(true)
    {
        return Err("Choose a .veltheme export path.".into());
    }
    let library = app
        .try_state::<crate::library_root::LibraryRoot>()
        .ok_or("Library root is not initialized.")?;
    validate_export_destination(&library, &output_path)?;
    let (staging, file) = create_export_staging(&output_path)?;
    let mut writer = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut files = vec!["manifest.json".to_owned(), "theme.css".to_owned()];
    if root.join("preview.png").exists() {
        files.push("preview.png".into());
    }
    if root.join("scheme.json").exists() {
        files.push("scheme.json".into());
    }
    for asset in &manifest.assets {
        files.push(asset.clone());
    }
    files.sort();
    files.dedup();
    for relative in files {
        if !valid_archive_path(&relative) {
            return Err("Installed theme contains an unsafe path.".into());
        }
        writer
            .start_file(&relative, options)
            .map_err(|error| error.to_string())?;
        let mut file = File::open(root.join(&relative)).map_err(|error| error.to_string())?;
        std::io::copy(&mut file, &mut writer).map_err(|error| error.to_string())?;
    }
    writer.finish().map_err(|error| error.to_string())?;
    fs::rename(&staging.0, &output_path).map_err(|error| error.to_string())?;
    Ok(())
}

pub(crate) fn export_theme_template(
    library: &crate::library_root::LibraryRoot,
    destination: String,
) -> Result<(), String> {
    validate_export_destination(library, Path::new(&destination))?;
    export_theme_template_file(destination)
}

fn export_theme_template_file(destination: String) -> Result<(), String> {
    let output_path = PathBuf::from(destination);
    if output_path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.eq_ignore_ascii_case("veltheme"))
        != Some(true)
    {
        return Err("Choose a .veltheme export path.".into());
    }
    let (staging, file) = create_export_staging(&output_path)?;
    let mut writer = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let files: [(&str, &[u8]); 6] = [
        (
            "manifest.json",
            include_bytes!("../../theme-template/manifest.json"),
        ),
        (
            "theme.css",
            include_bytes!("../../theme-template/theme.css"),
        ),
        (
            "README.md",
            include_bytes!("../../theme-template/README.md"),
        ),
        (
            "preview.png",
            include_bytes!("../../theme-template/preview.png"),
        ),
        (
            "assets/example-logo.svg",
            include_bytes!("../../theme-template/assets/example-logo.svg"),
        ),
        (
            "assets/example-wallpaper.svg",
            include_bytes!("../../theme-template/assets/example-wallpaper.svg"),
        ),
    ];
    for (name, bytes) in files {
        writer
            .start_file(name, options)
            .map_err(|error| error.to_string())?;
        writer.write_all(bytes).map_err(|error| error.to_string())?;
    }
    writer.finish().map_err(|error| error.to_string())?;
    fs::rename(&staging.0, &output_path).map_err(|error| error.to_string())?;
    Ok(())
}

pub(crate) fn save_custom_wallpaper(
    library: &crate::library_root::LibraryRoot,
    gate: &crate::backup_foundation::WriterGate,
    source: String,
) -> Result<String, String> {
    let _permit = gate.writer().map_err(str::to_owned)?;
    let source = PathBuf::from(source);
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !["png", "jpg", "jpeg", "webp"].contains(&extension.as_str()) {
        return Err("Wallpaper must be a PNG, JPEG, or WebP image.".into());
    }
    let metadata = fs::metadata(&source).map_err(|error| error.to_string())?;
    if metadata.len() == 0 || metadata.len() > 30 * 1024 * 1024 {
        return Err("Wallpaper must be smaller than 30 MB.".into());
    }
    let bytes = fs::read(&source).map_err(|error| error.to_string())?;
    let asset_name = format!(
        "{}.{}",
        uuid::Uuid::new_v4(),
        if extension == "jpeg" {
            "jpg"
        } else {
            extension.as_str()
        }
    );
    validate_asset(&format!("assets/{asset_name}"), &bytes)?;
    let directory = library.themes().join("backgrounds");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let destination = directory.join(asset_name);
    let temporary = destination.with_extension("staging");
    fs::write(&temporary, &bytes).map_err(|error| error.to_string())?;
    fs::rename(&temporary, &destination).map_err(|error| error.to_string())?;
    Ok(destination.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_blocks_theme_and_snippet_mutations_and_failure_releases_permit() {
        use std::{
            sync::{atomic::AtomicBool, mpsc},
            time::Duration,
        };
        let base = std::env::temp_dir().join(format!("vellum-theme-gate-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&base).unwrap();
        let root = crate::library_root::LibraryRoot::from_path(base.join("library")).unwrap();
        let gate = crate::backup_foundation::WriterGate::default();
        initialize_directories(&root, &gate).unwrap();
        let package = base.join("theme.veltheme");
        export_theme_template_file(package.to_string_lossy().into_owned()).unwrap();
        let snippet = base.join("sample.css");
        fs::write(&snippet, ".example { color: red; }").unwrap();

        for operation in 0..5 {
            let snapshot = gate.snapshot(&AtomicBool::new(false)).unwrap();
            let (started_tx, started_rx) = mpsc::channel();
            let (done_tx, done_rx) = mpsc::channel();
            let thread_root = root.clone();
            let thread_gate = gate.clone();
            let thread_package = package.clone();
            let thread_snippet = snippet.clone();
            let worker = std::thread::spawn(move || {
                started_tx.send(()).unwrap();
                let result = match operation {
                    0 | 1 => install_theme(
                        &thread_root,
                        &thread_gate,
                        thread_package.to_string_lossy().into_owned(),
                        operation == 1,
                        false,
                    )
                    .map(|_| ()),
                    2 => remove_theme(&thread_root, &thread_gate, "my-vellum-theme".into()),
                    3 => import_user_css_snippet(
                        &thread_root,
                        &thread_gate,
                        thread_snippet.to_string_lossy().into_owned(),
                    )
                    .map(|_| ()),
                    _ => remove_user_css_snippet(&thread_root, &thread_gate, "sample.css".into()),
                };
                done_tx.send(result).unwrap();
            });
            started_rx.recv().unwrap();
            assert!(
                done_rx.recv_timeout(Duration::from_millis(100)).is_err(),
                "operation {operation} completed during snapshot"
            );
            drop(snapshot);
            done_rx
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap();
            worker.join().unwrap();
        }
        assert!(remove_user_css_snippet(&root, &gate, "missing.css".into()).is_err());
        let snapshot = gate.snapshot(&AtomicBool::new(false)).unwrap();
        drop(snapshot);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn export_rejects_library_and_symlinked_parent() {
        let base =
            std::env::temp_dir().join(format!("vellum-theme-export-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(base.join("library")).unwrap();
        let root = crate::library_root::LibraryRoot::from_path(base.join("library")).unwrap();
        assert!(
            export_theme_template(
                &root,
                root.path()
                    .join("template.veltheme")
                    .to_string_lossy()
                    .into_owned()
            )
            .is_err()
        );
        assert!(
            export_theme_template(
                &root,
                base.join("template.veltheme")
                    .to_string_lossy()
                    .into_owned()
            )
            .is_ok()
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.path(), base.join("alias")).unwrap();
            assert!(
                export_theme_template(
                    &root,
                    base.join("alias/template.veltheme")
                        .to_string_lossy()
                        .into_owned()
                )
                .is_err()
            );
        }
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn bundled_theme_creator_template_passes_import_validation() {
        let destination =
            std::env::temp_dir().join(format!("vellum-template-{}.veltheme", uuid::Uuid::new_v4()));
        export_theme_template_file(destination.to_string_lossy().into_owned())
            .expect("write bundled template");
        let (manifest, files) =
            unpack_package(&destination).expect("template passes the real importer validator");
        assert_eq!(manifest.id, "my-vellum-theme");
        assert!(files.contains_key("README.md"));
        assert!(files.contains_key("assets/example-logo.svg"));
        assert!(files.contains_key("assets/example-wallpaper.svg"));
        let _ = fs::remove_file(destination);
    }

    fn manifest() -> ThemeManifest {
        ThemeManifest {
            format_version: 1,
            id: "sample-theme".into(),
            name: "Sample".into(),
            author: "Vellum".into(),
            theme_version: "1.0.0".into(),
            compatible_theme_api_version: "1".into(),
            description: String::new(),
            stylesheet: "theme.css".into(),
            preview: None,
            background_image: None,
            color_modes: vec!["light".into(), "dark".into(), "system".into()],
            assets: vec!["assets/pattern.svg".into()],
            branding: None,
            appearance_defaults: None,
            layout: None,
        }
    }

    #[test]
    fn theme_paths_reject_traversal_absolute_and_platform_paths() {
        assert!(valid_archive_path("assets/logo.png"));
        assert!(!valid_archive_path("../logo.png"));
        assert!(!valid_archive_path("/etc/passwd"));
        assert!(!valid_archive_path("C:\\Users\\name"));
    }

    #[test]
    fn css_may_only_reference_declared_local_assets() {
        let package = manifest();
        assert!(
            validate_css(
                ".x{background:url(\"assets/pattern.svg\")}",
                &package.assets
            )
            .is_ok()
        );
        assert!(
            validate_css(
                "@import url(https://example.com/theme.css);",
                &package.assets
            )
            .is_err()
        );
        assert!(validate_css(".x{background:url(assets/other.svg)}", &package.assets).is_err());
    }

    #[test]
    fn user_css_snippets_reject_imports_external_resources_and_comments() {
        assert!(validate_snippet_bytes(b".nav-row { letter-spacing: .01em; }").is_ok());
        assert!(validate_snippet_bytes(b"@import url(https://example.com/theme.css);").is_err());
        assert!(
            validate_snippet_bytes(b".logo { background-image: url(../private.png); }").is_err()
        );
        assert!(validate_snippet_bytes(b"/* hidden external url */ .x{}").is_err());
        assert!(validate_snippet_id("theme.css").is_ok());
        assert!(validate_snippet_id("../theme.css").is_err());
        assert!(validate_snippet_id("C:\\private.css").is_err());
    }

    #[test]
    fn optional_visual_layout_is_validated_for_portable_css_values() {
        let mut package = manifest();
        package.layout = Some(ThemeVisualLayout {
            wallpaper: Some(ThemeWallpaperLayout {
                position_x: Some(58.0),
                position_y: Some(43.0),
                size: Some("cover".into()),
                repeat: Some("no-repeat".into()),
            }),
            logo: Some(ThemeLogoLayout {
                size: Some(64),
                max_height: Some(68),
                object_fit: Some("contain".into()),
                padding: Some(0),
                offset_x: Some(-2),
                offset_y: Some(1),
            }),
        });
        assert!(validate_manifest(&package).is_ok());
        package
            .layout
            .as_mut()
            .unwrap()
            .wallpaper
            .as_mut()
            .unwrap()
            .position_x = Some(101.0);
        assert!(validate_manifest(&package).is_err());
    }

    #[test]
    fn configuration_schemes_reject_personal_resource_references() {
        assert!(validate_scheme(&serde_json::json!({"dashboard": {"widgets": []}})).is_ok());
        assert!(validate_scheme(&serde_json::json!({"spaceId": "private-space"})).is_err());
        assert!(validate_scheme(&serde_json::json!({"root": "/Users/person/notes"})).is_err());
    }

    #[test]
    fn synthetic_theme_package_with_assets_and_preview_is_installable() {
        let base = std::env::temp_dir().join(format!(
            "vellum-synthetic-theme-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&base).unwrap();
        let package = base.join("paper-studio.veltheme");
        // Minimal 1x1 transparent PNG.
        const TINY_PNG: &[u8] = &[
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x44, 0x41, 0x54, 0x78,
            0x9C, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00,
            0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
        ];
        let manifest = serde_json::json!({
            "formatVersion": 1,
            "id": "paper-studio",
            "name": "Paper Studio",
            "author": "Vellum Tests",
            "themeVersion": "1.0.0",
            "compatibleThemeApiVersion": "1",
            "description": "Synthetic theme fixture verifying local assets and preview.",
            "stylesheet": "theme.css",
            "preview": "preview.png",
            "assets": ["assets/logo.png", "assets/wallpaper.png"]
        });
        let file = File::create(&package).unwrap();
        let mut zip = ZipWriter::new(file);
        let options = SimpleFileOptions::default();
        zip.start_file("manifest.json", options).unwrap();
        zip.write_all(serde_json::to_string_pretty(&manifest).unwrap().as_bytes())
            .unwrap();
        zip.start_file("theme.css", options).unwrap();
        zip.write_all(b":root { --accent: #555; }").unwrap();
        zip.start_file("preview.png", options).unwrap();
        zip.write_all(TINY_PNG).unwrap();
        zip.start_file("assets/logo.png", options).unwrap();
        zip.write_all(TINY_PNG).unwrap();
        zip.start_file("assets/wallpaper.png", options).unwrap();
        zip.write_all(TINY_PNG).unwrap();
        zip.finish().unwrap();

        let (parsed, files) = unpack_package(&package).expect("valid synthetic theme package");
        assert_eq!(parsed.id, "paper-studio");
        assert!(files.contains_key("assets/logo.png"));
        assert!(files.contains_key("assets/wallpaper.png"));
        let preview = parsed
            .preview
            .as_ref()
            .and_then(|path| files.get(path))
            .expect("packaged preview image");
        assert!(preview.starts_with(b"\x89PNG\r\n\x1a\n"));
        assert!(preview.len() <= MAX_PREVIEW_BYTES);

        let _ = fs::remove_dir_all(&base);
    }

    fn write_test_veltheme(
        path: &Path,
        id: &str,
        name: &str,
        version: &str,
        css: &str,
    ) {
        let manifest = serde_json::json!({
            "formatVersion": 1,
            "id": id,
            "name": name,
            "author": "Test Author",
            "themeVersion": version,
            "compatibleThemeApiVersion": "1",
            "description": "Regression test theme",
            "stylesheet": "theme.css",
            "assets": []
        });
        let file = File::create(path).unwrap();
        let mut zip = ZipWriter::new(file);
        let options = SimpleFileOptions::default();
        zip.start_file("manifest.json", options).unwrap();
        zip.write_all(serde_json::to_string_pretty(&manifest).unwrap().as_bytes())
            .unwrap();
        zip.start_file("theme.css", options).unwrap();
        zip.write_all(css.as_bytes()).unwrap();
        zip.finish().unwrap();
    }

    #[test]
    fn install_discovers_immediately_persists_across_restarts_coexists_and_handles_replacement() {
        let base = std::env::temp_dir().join(format!(
            "vellum-theme-workflow-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&base).unwrap();
        let library_path = base.join("library");
        let root = crate::library_root::LibraryRoot::from_path(library_path.clone()).unwrap();
        let gate = crate::backup_foundation::WriterGate::default();
        initialize_directories(&root, &gate).unwrap();

        let pkg_a_v1 = base.join("brushed-metal-classic-v1.veltheme");
        write_test_veltheme(
            &pkg_a_v1,
            "brushed-metal-classic",
            "Brushed Metal Classic",
            "1.0.0",
            "/* Inspired by https://example.com */\n:root { --accent: #888; }",
        );
        let pkg_b = base.join("nordic-paper.veltheme");
        write_test_veltheme(
            &pkg_b,
            "nordic-paper",
            "Nordic Paper",
            "1.0.0",
            ":root { --accent: #444; }",
        );
        let pkg_a_v2 = base.join("brushed-metal-classic-v2.veltheme");
        write_test_veltheme(
            &pkg_a_v2,
            "brushed-metal-classic",
            "Brushed Metal Classic",
            "2.0.0",
            ":root { --accent: #aaa; }",
        );

        // 1. Install first theme and verify immediate discovery.
        let installed = install_theme(
            &root,
            &gate,
            pkg_a_v1.to_string_lossy().into_owned(),
            false,
            false,
        )
        .unwrap();
        assert_eq!(installed.id, "brushed-metal-classic");
        let discovered = list_user_themes_in(&root.themes()).unwrap();
        assert_eq!(discovered.len(), 1);
        assert_eq!(discovered[0].manifest.id, "brushed-metal-classic");
        assert_eq!(discovered[0].manifest.theme_version, "1.0.0");
        let rev_v1 = discovered[0].stylesheet_revision.clone().unwrap();

        // 2. Install a second community theme with a different ID and verify coexistence.
        install_theme(
            &root,
            &gate,
            pkg_b.to_string_lossy().into_owned(),
            false,
            false,
        )
        .unwrap();
        let discovered = list_user_themes_in(&root.themes()).unwrap();
        assert_eq!(discovered.len(), 2);
        let ids: Vec<&str> = discovered.iter().map(|t| t.manifest.id.as_str()).collect();
        assert_eq!(ids, vec!["brushed-metal-classic", "nordic-paper"]);

        // 3. Duplicate ID without replace=true must fail and not overwrite existing v1.0.0.
        let duplicate_err = install_theme(
            &root,
            &gate,
            pkg_a_v2.to_string_lossy().into_owned(),
            false,
            false,
        )
        .unwrap_err();
        assert!(duplicate_err.contains("already installed"));
        let discovered = list_user_themes_in(&root.themes()).unwrap();
        assert_eq!(
            discovered
                .iter()
                .find(|t| t.manifest.id == "brushed-metal-classic")
                .unwrap()
                .manifest
                .theme_version,
            "1.0.0"
        );

        // 4. Duplicate ID with replace=true updates the theme cleanly.
        install_theme(
            &root,
            &gate,
            pkg_a_v2.to_string_lossy().into_owned(),
            true,
            false,
        )
        .unwrap();

        // 5. Simulate application restart with a fresh LibraryRoot on the same path.
        let restarted_root = crate::library_root::LibraryRoot::from_path(library_path).unwrap();
        let persisted = list_user_themes_in(&restarted_root.themes()).unwrap();
        assert_eq!(persisted.len(), 2);
        let updated_a = persisted
            .iter()
            .find(|t| t.manifest.id == "brushed-metal-classic")
            .unwrap();
        assert_eq!(updated_a.manifest.theme_version, "2.0.0");
        assert_ne!(updated_a.stylesheet_revision.as_ref().unwrap(), &rev_v1);

        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn velsnippet_packages_import_list_read_and_export_with_custom_values() {
        let base = std::env::temp_dir().join(format!(
            "vellum-velsnippet-test-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&base).unwrap();
        let root = crate::library_root::LibraryRoot::from_path(base.join("library")).unwrap();
        let gate = crate::backup_foundation::WriterGate::default();
        initialize_directories(&root, &gate).unwrap();

        let aqua_pkg = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../examples/snippets/aqua-accent.velsnippet");
        let polish_pkg = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../examples/snippets/workspace-polish.velsnippet");

        let imported_aqua = import_user_css_snippet(
            &root,
            &gate,
            aqua_pkg.to_string_lossy().into_owned(),
        )
        .unwrap();
        assert_eq!(imported_aqua.kind, "velsnippet");
        assert_eq!(imported_aqua.manifest.as_ref().unwrap().id, "aqua-accent");

        let imported_polish = import_user_css_snippet(
            &root,
            &gate,
            polish_pkg.to_string_lossy().into_owned(),
        )
        .unwrap();
        assert_eq!(imported_polish.kind, "velsnippet");

        let listed = list_user_css_snippets_in(&root.snippets()).unwrap();
        assert_eq!(listed.len(), 2);

        let css = read_user_css_snippet_in(&root.snippets(), "aqua-accent.velsnippet").unwrap();
        assert!(css.contains("--aqua-accent"));

        let mut custom = serde_json::Map::new();
        custom.insert("accent".into(), serde_json::json!("#ff6600"));
        let exported_path = base.join("exported-aqua.velsnippet");
        export_user_css_snippet(
            &root,
            "aqua-accent.velsnippet".into(),
            exported_path.to_string_lossy().into_owned(),
            Some(custom),
        )
        .unwrap();
        let exported_bytes = fs::read(&exported_path).unwrap();
        let (exported_manifest, _, _) =
            crate::snippet_config::unpack_velsnippet_bytes(&exported_bytes).unwrap();
        match &exported_manifest.parameters[0] {
            crate::snippet_config::SnippetParameter::Color { default, .. } => {
                assert_eq!(default, "#ff6600");
            }
            _ => panic!("expected color parameter"),
        }

        // Original installed package remains unmodified.
        let original_bytes = fs::read(root.snippets().join("aqua-accent.velsnippet")).unwrap();
        let (original_manifest, _, _) =
            crate::snippet_config::unpack_velsnippet_bytes(&original_bytes).unwrap();
        match &original_manifest.parameters[0] {
            crate::snippet_config::SnippetParameter::Color { default, .. } => {
                assert_eq!(default, "#216ac1");
            }
            _ => panic!("expected color parameter"),
        }

        // Preference validation accepts .velsnippet with safe values and rejects unsafe values.
        let valid_pref = serde_json::json!({
            "version": 1,
            "items": [{
                "id": "aqua-accent.velsnippet",
                "enabled": true,
                "order": 0,
                "values": { "accent": "#ff6600" }
            }]
        });
        assert!(crate::persistence::validate_css_snippet_preferences(&valid_pref).is_ok());
        let bad_pref = serde_json::json!({
            "version": 1,
            "items": [{
                "id": "aqua-accent.velsnippet",
                "enabled": true,
                "order": 0,
                "values": { "accent": "url(https://evil.test)" }
            }]
        });
        assert!(crate::persistence::validate_css_snippet_preferences(&bad_pref).is_err());

        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn strip_css_important_removes_important_outside_strings_and_comments() {
        let input = r#"
            /* keep !important in comments */
            .a { content: "keep !important in string"; color: red !important; }
            .b { padding: 24px ! IMPORTANT ; margin: 10px !/*c*/important; }
            .c { --not-important: 1; }
        "#;
        let output = strip_css_important(input);
        assert!(output.contains("/* keep !important in comments */"));
        assert!(output.contains("\"keep !important in string\""));
        assert!(output.contains("--not-important: 1;"));
        assert!(!output.contains("red !important"));
        assert!(!output.contains("! IMPORTANT"));
        assert!(!output.contains("!/*c*/important"));
    }
}
