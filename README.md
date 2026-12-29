<div align="center">

# Vellum.

**One space. A clearer mind.**

A local-first workspace for studying, writing, reading and organizing knowledge.

[Download Vellum](https://github.com/Lameira3730/Vellum/releases/latest) · [Explore features](#features) · [Report an issue](https://github.com/Lameira3730/Vellum/issues)

<sub>macOS · Windows · Beta</sub>

<br>

<img src="docs/assets/screenshots/hero.svg" width="100%" alt="Vellum in light mode, with Markdown lecture notes and a Rust PDF open side by side." />

<sub>Write, read and reference your material without leaving your workspace.</sub>

</div>

---

## A space for every way you work

Studying often means switching between documents, notes, deadlines and different applications. Vellum brings these together in a single desktop workspace, with a quiet interface that keeps the focus on your work.

Create a Space for a course, a research project or personal interests. Keep the relevant material together, arrange it the way you like and return to it whenever you need.

## Features

| | |
| :--- | :--- |
| **Flexible workspaces** | Organize your material into Spaces, with multiple workspaces, resizable split panes and tabs. |
| **Markdown editor** | Write with Source, Live Preview and Reading modes. Format notes with headings, code blocks, tables and mathematical expressions. |
| **Integrated PDF reader** | Read documents alongside your notes, annotate pages and keep independent reading positions in different tabs. |
| **Global Library** | Find notes and documents across Spaces, search by title, manage tags and revisit favorites. |
| **Calendar & tasks** | Plan study sessions, manage deadlines and set reminders within the same application. |
| **Study statistics** | Track time spent studying and review your activity. |
| **Personalization** | Make the workspace your own with themes and configurable appearance settings. |

## Pick up where you left off

Vellum remembers your workspace layout, open tabs and reading state. Open a Space and continue working without rebuilding your setup every time.

Open the same note or document in multiple tabs to work with different sections side by side, while keeping the underlying content shared.

## Local by design

Your notes and workspace data are stored locally. Core functionality works without an internet connection, and notes are stored as Markdown files.

Vellum is designed to give you control over your study environment and keep distractions to a minimum. An internet connection is needed for checking and downloading application updates.

## Download

Choose the installer for your operating system and architecture from the [latest release](https://github.com/Lameira3730/Vellum/releases/latest).

| Platform | Architecture | Format |
| :--- | :--- | :--- |
| macOS | Apple Silicon (M series) | DMG |
| macOS | Intel | DMG |
| Windows | x64 (64-bit) | EXE / ZIP |
| Windows | x86 (32-bit) | EXE / ZIP |

Windows ZIP archives contain the matching installer; they are not portable builds. The x86 package is a compatibility build.

### Installation

- **macOS:** Open the DMG and move Vellum to your Applications folder.
- **Windows:** Run the EXE installer, or extract the ZIP and run the installer inside.

Existing installations can check for updates in **Settings → About → Check for updates**.

> **Beta software:** Vellum is still in active development. macOS packages are not notarized and Windows installers are not Authenticode-signed, so system security warnings may appear.

## Built with

- **Tauri & Rust** — desktop application and native functionality
- **React & TypeScript** — user interface
- **CodeMirror** — Markdown editing
- **PDF.js** — document rendering
- **SQLite** — local persistence

### Development

Install Node.js, Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform.

```bash
git clone https://github.com/Lameira3730/Vellum.git
cd Vellum
npm ci
npm run tauri dev
```

Build the frontend:

```bash
npm run build
```

For release preparation and project direction, see the [release guide](docs/RELEASING.md) and [roadmap](docs/ROADMAP.md).

## Feedback

Vellum is evolving. If you encounter a bug, have a feature suggestion or want to share your experience, open an [issue on GitHub](https://github.com/Lameira3730/Vellum/issues).

---

<div align="center">
  <strong>Vellum.</strong><br>
  <sub>Made for curious minds.</sub>
</div>
