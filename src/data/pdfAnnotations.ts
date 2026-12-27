import { invoke } from "./persistenceInvoke.ts";

export type PdfAnnotationColor = "yellow" | "green" | "blue" | "pink";
export type PdfAnnotation = {
  id: string;
  documentId: string;
  pageNumber: number;
  kind: "highlight" | "underline";
  color: PdfAnnotationColor;
  selectedText: string;
  comment: string;
  rects: [number, number, number, number][];
  createdAt: number;
  updatedAt: number;
};
export type NewPdfAnnotation = Omit<PdfAnnotation, "id" | "createdAt" | "updatedAt">;

export const pdfAnnotationsRepository = {
  list: (documentId: string) => invoke<PdfAnnotation[]>("list_pdf_annotations", { documentId }),
  create: (input: NewPdfAnnotation) => invoke<PdfAnnotation>("create_pdf_annotation", { input }),
  update: (id: string, color: PdfAnnotationColor, comment: string) => invoke<PdfAnnotation>("update_pdf_annotation", { id, color, comment }),
  delete: (id: string) => invoke<void>("delete_pdf_annotation", { id }),
};
