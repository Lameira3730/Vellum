export const noteFileExtensions = ["md", "markdown", "txt"] as const;
export const documentFileExtensions = ["pdf", "epub", "doc", "docx", "odt", "rtf", "ppt", "pptx", "xls", "xlsx", "csv", "png", "jpg", "jpeg", "webp", "gif"] as const;

export function classifyImportPaths(paths: string[]) {
  const notes: string[] = [];
  const documents: string[] = [];
  const unsupported: string[] = [];
  for (const path of paths) {
    const extension = path.split(/[\\/]/).pop()?.split(".").pop()?.toLowerCase() ?? "";
    if ((noteFileExtensions as readonly string[]).includes(extension)) notes.push(path);
    else if ((documentFileExtensions as readonly string[]).includes(extension)) documents.push(path);
    else unsupported.push(path);
  }
  return { notes, documents, unsupported };
}
