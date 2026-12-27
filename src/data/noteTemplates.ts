import { invoke } from "./persistenceInvoke.ts";

export type NoteTemplate = { id: string; spaceId: string | null; title: string; content: string; favorite: boolean; useCount: number; lastUsedAt: number | null; createdAt: number; updatedAt: number };
export type TemplateValues = { title: string; date: Date; space: string };
export type ResolvedTemplate = { content: string; cursor: number };

export const noteTemplatesRepository = {
  list: (spaceId: string | null) => invoke<NoteTemplate[]>("list_note_templates", { spaceId }),
  create: (spaceId: string | null, title: string, content: string) => invoke<NoteTemplate>("create_note_template", { spaceId, title, content }),
  update: (id: string, spaceId: string | null, title: string, content: string) => invoke<NoteTemplate>("update_note_template", { id, spaceId, title, content }),
  duplicate: (id: string, title: string) => invoke<NoteTemplate>("duplicate_note_template", { id, title }),
  remove: (id: string) => invoke<void>("delete_note_template", { id }),
  favorite: (id: string, favorite: boolean) => invoke<void>("set_note_template_favorite", { id, favorite }),
  markUsed: (id: string) => invoke<void>("mark_note_template_used", { id }),
  import: (spaceId: string | null, paths: string[]) => invoke<NoteTemplate[]>("import_note_templates", { spaceId, paths }),
  export: (id: string, path: string) => invoke<void>("export_note_template", { id, path }),
};

const pad = (value: number) => String(value).padStart(2, "0");
export function resolveTemplate(source: string, values: TemplateValues): ResolvedTemplate {
  const date = `${values.date.getFullYear()}-${pad(values.date.getMonth() + 1)}-${pad(values.date.getDate())}`;
  const time = `${pad(values.date.getHours())}:${pad(values.date.getMinutes())}`;
  let cursor = -1;
  const content = source.replace(/\{\{(title|date|time|space|cursor)\}\}/g, (match, key: string, offset: number) => {
    if (key === "cursor") { if (cursor < 0) cursor = offset; return ""; }
    if (key === "title") return values.title;
    if (key === "date") return date;
    if (key === "time") return time;
    if (key === "space") return values.space;
    return match;
  });
  if (cursor < 0) cursor = content.length;
  else cursor = source.slice(0, cursor).replace(/\{\{(?:title|date|time|space|cursor)\}\}/g, (match) => match === "{{cursor}}" ? "" : match === "{{title}}" ? values.title : match === "{{space}}" ? values.space : match === "{{date}}" ? date : time).length;
  return { content, cursor };
}

export const STARTER_NOTE_TEMPLATES = [
  { title: "Lecture notes", content: "# {{title}}\n\n**Course:** {{space}}  \n**Date:** {{date}}\n\n## Key ideas\n- {{cursor}}\n\n## Questions\n- " },
  { title: "Cornell notes", content: "# {{title}}\n\n| Cues | Notes |\n| --- | --- |\n| {{cursor}} |  |\n\n## Summary\n" },
  { title: "Exam revision", content: "# {{title}}\n\n**Review date:** {{date}}\n\n## Topics to review\n- {{cursor}}\n\n## Practice questions\n1. \n\n## Still unclear\n" },
  { title: "Lab report", content: "# {{title}}\n\n**Date:** {{date}}\n\n## Objective\n{{cursor}}\n\n## Method\n\n## Results\n\n## Discussion\n\n## Conclusion\n" },
  { title: "Meeting notes", content: "# {{title}}\n\n**Date:** {{date}} · **Time:** {{time}}\n**Space:** {{space}}\n\n## Attendees\n- {{cursor}}\n\n## Notes\n\n## Decisions\n\n## Actions\n- [ ] " },
  { title: "Weekly planning", content: "# {{title}}\n\n**Week of:** {{date}}\n\n## Priorities\n1. {{cursor}}\n\n## Schedule\n\n## Notes\n" },
] as const;
