import { formatRelativeUpdate } from "../dashboard/activity.ts";

export function formatLibraryModified(timestampSeconds: number, nowMilliseconds?: number): string {
  return formatRelativeUpdate(timestampSeconds, nowMilliseconds);
}

export function noteImageAttachmentHashes(contents: readonly string[]): Set<string> {
  const hashes = new Set<string>();
  const reference = /vellum-image\/([a-f\d]{64})\.(?:png|jpe?g|gif|webp)(?=$|[?#\s)"'>])/gi;
  for (const content of contents) {
    for (const match of content.matchAll(reference)) {
      if (match[1]) hashes.add(match[1].toLowerCase());
    }
  }
  return hashes;
}

export function isNoteImageAttachment(contentHash: string | null | undefined, attachmentHashes: ReadonlySet<string>): boolean {
  return typeof contentHash === "string" && attachmentHashes.has(contentHash.toLowerCase());
}
