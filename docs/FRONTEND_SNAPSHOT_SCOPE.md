# Frontend snapshot scope

The current backend staging primitive does not capture WebView localStorage. The
sidebar open state and width are nonportable UI state and are excluded from this
snapshot. The legacy `vellum.theme` and `vellum.material` keys are migration
inputs only; the database-backed appearance preferences are the portable source
after migration. This staging primitive is not a full-library backup and does
not satisfy the full backup contract's requirement to migrate sidebar preferences.

The main window capability denies frontend creation of windows and webviews. A
snapshot checks the current WebView window count before its flush. Native Rust
window creation is not governed by that frontend capability; any future native
window creation must be integrated with a process-wide preparation lease before
it is enabled. External processes and direct browser profile writes are outside
frontend coordination.
