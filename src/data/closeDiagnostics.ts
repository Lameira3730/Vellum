/** Temporary diagnostics for tracing the native window shutdown lifecycle. */
export function closeDiagnostic(step: string, detail?: unknown): void {
  if (import.meta.env?.DEV !== true) return;
  const record = { at: new Date().toISOString(), step, detail };
  const diagnosticsWindow = window as Window & { __vellumCloseDiagnostics?: typeof record[] };
  (diagnosticsWindow.__vellumCloseDiagnostics ??= []).push(record);
  console.info(`[vellum-close] ${record.at} ${step}`, detail ?? "");
}
