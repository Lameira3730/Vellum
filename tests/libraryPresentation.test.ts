import test from "node:test";
import assert from "node:assert/strict";
import { formatLibraryModified, isNoteImageAttachment, noteImageAttachmentHashes } from "../src/data/libraryPresentation.ts";

test("Library modified dates use persisted Unix seconds", () => {
  const now = Date.UTC(2026, 11, 27, 12);
  assert.equal(formatLibraryModified(now / 1000, now), "Today");
  assert.equal(formatLibraryModified(now / 1000 - 86_400, now), "Yesterday");
});

test("only documents whose content hash is owned by a note image reference are attachments", () => {
  const attachmentHash = "a".repeat(64);
  const standaloneHash = "b".repeat(64);
  const refs = noteImageAttachmentHashes([
    `Text ![diagram](vellum-image/${attachmentHash}.png)`,
    `![remote](https://example.test/${standaloneHash}.png)`,
  ]);
  assert.equal(isNoteImageAttachment(attachmentHash, refs), true);
  assert.equal(isNoteImageAttachment(standaloneHash, refs), false);
  assert.equal(isNoteImageAttachment(null, refs), false);
});
