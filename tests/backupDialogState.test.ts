import { test } from "node:test";
import { strict as assert } from "node:assert";
import {
  backupDialogReducer,
  backupStageLabel,
  initialBackupDialogState,
  suggestedBackupFilename,
} from "../src/data/backupDialogState.ts";

test("dialog progresses through preparation, failure, retry and completion states", () => {
  const destination = "/backups/vellum.velbackup";
  const started = backupDialogReducer(initialBackupDialogState, { type: "start", destination });
  assert.equal(started.status, "running");
  assert.equal(started.destination, destination);
  const prepared = backupDialogReducer(started, { type: "progress", progress: { operationId: "op", stage: "preparation", bytesCompleted: 0, bytesTotal: null } });
  assert.equal(backupStageLabel(prepared.progress!.stage), "Preparing your library…");
  assert.equal(prepared.progress?.bytesTotal, null);
  const failed = backupDialogReducer(prepared, { type: "failure", error: "Cancelled", snapshotId: "retained" });
  assert.equal(failed.status, "failed");
  assert.equal(failed.retrySnapshotId, "retained");
  const retrying = backupDialogReducer(failed, { type: "start", destination });
  assert.equal(retrying.retrySnapshotId, "retained");
  const complete = backupDialogReducer(retrying, { type: "success", result: { operationId: "op-2", destination } });
  assert.equal(complete.status, "complete");
  assert.equal(complete.retrySnapshotId, null);
  assert.equal(complete.result?.destination, destination);
  assert.equal(backupDialogReducer(complete, { type: "reset" }).status, "ready");
});

test("suggested filename is a dated portable .velbackup name", () => {
  assert.equal(suggestedBackupFilename(new Date(2026, 0, 5)), "vellum-backup-2026-01-05.velbackup");
});
