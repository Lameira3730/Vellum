//! The single startup-resolved location for Vellum's local library.
//! This currently selects the existing Tauri app-data directory; it does not
//! migrate, move or remove user files.
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};

#[derive(Clone, Debug)]
pub(crate) struct LibraryRoot(PathBuf);

impl LibraryRoot {
    pub(crate) fn resolve<R: Runtime>(app: &AppHandle<R>) -> Result<Self, String> {
        let path = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("Unable to resolve Vellum's local data directory: {error}"))?;
        Self::from_path(path)
    }

    pub(crate) fn from_path(path: PathBuf) -> Result<Self, String> {
        if !path.is_absolute() {
            return Err("The library root must be an absolute path.".into());
        }
        Ok(Self(path))
    }

    pub(crate) fn path(&self) -> &Path {
        &self.0
    }
    pub(crate) fn database(&self) -> PathBuf {
        self.0.join("vellum.sqlite3")
    }
    pub(crate) fn notes(&self) -> PathBuf {
        self.0.join("notes")
    }
    pub(crate) fn documents(&self) -> PathBuf {
        self.0.join("documents")
    }
    pub(crate) fn cache(&self) -> PathBuf {
        self.0.join("cache")
    }
    pub(crate) fn themes(&self) -> PathBuf {
        self.0.join("themes")
    }
    pub(crate) fn snippets(&self) -> PathBuf {
        self.0.join("snippets")
    }

    /// Keep asset access limited to the same theme directory used by the theme
    /// service. The callback makes the scope decision testable without a webview.
    pub(crate) fn configure_theme_asset_scope<E>(
        &self,
        allow: impl FnOnce(&Path, bool) -> Result<(), E>,
    ) -> Result<(), E> {
        allow(&self.themes(), true)
    }
}
