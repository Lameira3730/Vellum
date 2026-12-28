import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Copy, Highlighter, List, Maximize, MessageSquare, Minus, Plus, Underline, X } from "lucide-react";
import { GlobalWorkerOptions, getDocument, TextLayer, type PDFDocumentLoadingTask, type PDFDocumentProxy, type PDFPageProxy, type RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { documentsRepository } from "./data/documents";
import { pdfAnnotationsRepository, type PdfAnnotation, type PdfAnnotationColor } from "./data/pdfAnnotations";
import { annotationRectStyle, relativeSelectionRects } from "./data/pdfAnnotationGeometry";
import { closeDiagnostic } from "./data/closeDiagnostics.ts";

GlobalWorkerOptions.workerSrc = workerUrl;

type PageSize = { width: number; height: number };
type ZoomGesture = { baseZoom: number; currentZoom: number; clientX: number; clientY: number; scrollLeft: number; scrollTop: number };
type TextSelection = { pageNumber: number; text: string; rects: [number, number, number, number][]; x: number; y: number };
const annotationColors: PdfAnnotationColor[] = ["yellow", "green", "blue", "pink"];
const fallbackPageSize: PageSize = { width: 612, height: 792 };
const minimumZoom = 0.25;
const maximumZoom = 3;
const zoomStep = 0.1;

export type PdfReadingState = {
  pdfPage?: number;
  scrollTop?: number;
  scrollLeft?: number;
  zoom?: number;
  zoomMode?: "fit-page" | "fit-width" | "manual";
};

type PdfViewerProps = { documentId: string; title: string; tabId?: string; active?: boolean; readingState?: PdfReadingState; onReadingStateChange?: (state: PdfReadingState) => void };

export default function PdfViewer({ documentId, title, tabId, active = true, readingState, onReadingStateChange }: PdfViewerProps) {
  const viewer = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pdf = useRef<PDFDocumentProxy | null>(null);
  const loadingTask = useRef<PDFDocumentLoadingTask | null>(null);
  const pages = useRef(new Map<number, PDFPageProxy>());
  const renderTasks = useRef(new Map<number, RenderTask>());
  const textLayers = useRef(new Map<number, TextLayer>());
  const renderTokens = useRef(new Map<number, number>());
  const pageElements = useRef(new Map<number, HTMLDivElement>());
  const pageSizes = useRef<Record<number, PageSize>>({});
  const viewportResizePending = useRef(false);
  const renderGeneration = useRef(0);
  const zoomGesture = useRef<ZoomGesture | null>(null);
  const zoomSettleTimer = useRef<number | null>(null);
  const webkitGestureActive = useRef(false);
  const readingStateTimer = useRef<number | null>(null);
  const pendingReadingState = useRef<PdfReadingState | null>(null);
  const restoredDocumentId = useRef<string | null>(null);
  const pendingPageNavigation = useRef<number | null>(null);
  const currentPageRef = useRef(1);
  const zoomRef = useRef(1);
  const zoomModeRef = useRef<PdfReadingState["zoomMode"]>(readingState?.zoomMode ?? "fit-width");
  const onReadingStateChangeRef = useRef(onReadingStateChange);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [pageError, setPageError] = useState("");
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [metrics, setMetrics] = useState<Record<number, PageSize>>({});
  const [availableWidth, setAvailableWidth] = useState(0);
  const [availableHeight, setAvailableHeight] = useState(0);
  const [viewportReady, setViewportReady] = useState(false);
  const [zoomMode, setZoomMode] = useState<PdfReadingState["zoomMode"]>(readingState?.zoomMode ?? "fit-width");
  const fitToWidth = zoomMode === "fit-width";
  const [zoom, setZoom] = useState(readingState?.zoom ?? 1);
  const [metricsDocumentKey, setMetricsDocumentKey] = useState<string | null>(null);
  const [gestureZoom, setGestureZoom] = useState<number | null>(null);
  const [annotations, setAnnotations] = useState<PdfAnnotation[]>([]);
  const [selectionMenu, setSelectionMenu] = useState<TextSelection | null>(null);
  const [editingAnnotation, setEditingAnnotation] = useState<string | null>(null);
  const [draftComment, setDraftComment] = useState("");
  const [draftColor, setDraftColor] = useState<PdfAnnotationColor>("yellow");
  const [annotationsOpen, setAnnotationsOpen] = useState(false);
  const [annotationError, setAnnotationError] = useState("");

  useEffect(() => { currentPageRef.current = currentPage; }, [currentPage]);
  useEffect(() => { zoomRef.current = zoom; }, [zoom]);
  useEffect(() => { zoomModeRef.current = zoomMode; }, [zoomMode]);
  useEffect(() => { onReadingStateChangeRef.current = onReadingStateChange; }, [onReadingStateChange]);

  useEffect(() => {
    let current = true;
    setAnnotations([]);
    setAnnotationError("");
    void pdfAnnotationsRepository.list(documentId).then((items) => { if (current) setAnnotations(items); }).catch((reason) => { if (current) setAnnotationError(String(reason)); });
    return () => { current = false; };
  }, [documentId]);
  useEffect(() => {
    let current = true;
    const changed = (event: Event) => {
      if ((event as CustomEvent<{ documentId: string }>).detail?.documentId !== documentId) return;
      void pdfAnnotationsRepository.list(documentId).then((items) => { if (current) setAnnotations(items); }).catch((reason) => { if (current) setAnnotationError(String(reason)); });
    };
    window.addEventListener("vellum:pdf-annotations-changed", changed);
    return () => { current = false; window.removeEventListener("vellum:pdf-annotations-changed", changed); };
  }, [documentId]);
  useEffect(() => {
    if (!selectionMenu) return;
    const dismiss = (event: KeyboardEvent) => { if (event.key === "Escape") setSelectionMenu(null); };
    const outside = (event: PointerEvent) => { if (!(event.target as Element).closest?.(".pdf-selection-menu")) setSelectionMenu(null); };
    window.addEventListener("keydown", dismiss);
    window.addEventListener("pointerdown", outside, true);
    return () => { window.removeEventListener("keydown", dismiss); window.removeEventListener("pointerdown", outside, true); };
  }, [selectionMenu]);

  const emitReadingState = (immediate = false) => {
    if (!onReadingStateChangeRef.current || !active || status !== "ready" || restoredDocumentId.current !== layoutKey) return;
    const element = scroller.current;
    if (!element) return;
    pendingReadingState.current = { pdfPage: currentPageRef.current, scrollTop: element.scrollTop, scrollLeft: element.scrollLeft, zoom: zoomRef.current, zoomMode: zoomModeRef.current ?? "fit-width" };
    const flush = () => {
      readingStateTimer.current = null;
      const next = pendingReadingState.current;
      pendingReadingState.current = null;
      if (next) onReadingStateChangeRef.current?.(next);
    };
    if (immediate) {
      if (readingStateTimer.current !== null) window.clearTimeout(readingStateTimer.current);
      flush();
    } else if (readingStateTimer.current === null) readingStateTimer.current = window.setTimeout(flush, 200);
  };

  useEffect(() => () => emitReadingState(true), [active, documentId, status]);

  const releasePage = (pageNumber: number) => {
    textLayers.current.get(pageNumber)?.cancel();
    textLayers.current.delete(pageNumber);
    const textContainer = pageElements.current.get(pageNumber)?.querySelector<HTMLElement>(".pdf-text-layer");
    if (textContainer) { textContainer.replaceChildren(); delete textContainer.dataset.renderKey; }
    renderTokens.current.delete(pageNumber);
    renderTasks.current.get(pageNumber)?.cancel();
    renderTasks.current.delete(pageNumber);
    const canvas = pageElements.current.get(pageNumber)?.querySelector("canvas");
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
      delete canvas.dataset.renderKey;
      delete canvas.dataset.renderSpec;
    }
    pages.current.get(pageNumber)?.cleanup();
    pages.current.delete(pageNumber);
  };

  const releaseAllPages = () => {
    for (const pageNumber of new Set([...renderTasks.current.keys(), ...pages.current.keys(), ...pageElements.current.keys()])) releasePage(pageNumber);
  };

  useEffect(() => {
    if (!active) return;
    const element = scroller.current;
    if (!element) return;
    const updateViewport = () => {
      if (document.body.classList.contains("is-resizing-layout")) {
        viewportResizePending.current = true;
        return;
      }
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        setViewportReady(false);
        return;
      }
      setAvailableWidth((current) => current === width ? current : width);
      setAvailableHeight((current) => current === height ? current : height);
      setViewportReady(true);
    };
    const finishResize = () => {
      if (!viewportResizePending.current) return;
      viewportResizePending.current = false;
      updateViewport();
    };
    updateViewport();
    const frame = window.requestAnimationFrame(updateViewport);
    const observer = new ResizeObserver(updateViewport);
    observer.observe(element);
    window.addEventListener("vellum:layout-resize-end", finishResize);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("vellum:layout-resize-end", finishResize);
    };
  }, [active]);

  const layoutKey = `${tabId ?? "standalone"}:${documentId}`;

  useEffect(() => {
    let active = true;
    releaseAllPages();
    pageSizes.current = {};
    setMetrics({});
    setStatus("loading");
    setMetricsDocumentKey(null);
    setError("");
    setPageError("");
    setPageCount(0);
    const savedPage = Math.max(1, Math.round(readingState?.pdfPage ?? 1));
    setCurrentPage(savedPage);
    setPageInput(String(savedPage));
    setZoomMode(readingState?.zoomMode ?? "fit-width");
    setZoom(readingState?.zoom ?? 1);
    restoredDocumentId.current = null;
    pendingPageNavigation.current = null;

    const start = async () => {
      try {
        const bytes = await documentsRepository.read(documentId);
        if (!active) return;
        loadingTask.current = getDocument({
          data: bytes,
          // PDF.js 6.x removed eval/new Function support; keep scripting disabled.
          enableScripting: false,
        } as Parameters<typeof getDocument>[0]);
        pdf.current = await loadingTask.current.promise;
        if (!active) return;
        setPageCount(pdf.current.numPages);
        setStatus("ready");
      } catch (reason) {
        if (!active) return;
        const message = reason instanceof Error ? reason.message : String(reason);
        setError(message.toLowerCase().includes("password") ? "This PDF is password-protected." : "This PDF could not be opened.");
        setStatus("error");
      }
    };

    void start();
    return () => {
      active = false;
      releaseAllPages();
      const currentPdf = pdf.current;
      pdf.current = null;
      const task = loadingTask.current;
      loadingTask.current = null;
      void currentPdf?.cleanup(false);
      void task?.destroy();
    };
  }, [documentId]);

  useEffect(() => {
    const document = pdf.current;
    if (status !== "ready" || !document || !pageCount) return;
    let cancelled = false;
    let nextPage = 1;
    const sizes: Record<number, PageSize> = {};
    const readPageSizes = async () => {
      const readNext = async () => {
        while (!cancelled) {
          const pageNumber = nextPage++;
          if (pageNumber > pageCount) return;
          const page = await document.getPage(pageNumber);
          if (cancelled) { page.cleanup(); return; }
          const size = page.getViewport({ scale: 1 });
          sizes[pageNumber] = { width: size.width, height: size.height };
          page.cleanup();
        }
      };
      try {
        await Promise.all(Array.from({ length: Math.min(8, pageCount) }, () => readNext()));
        if (cancelled) return;
        pageSizes.current = sizes;
        setMetrics(sizes);
        setMetricsDocumentKey(layoutKey);
      } catch (reason) {
        if (cancelled) return;
        setPageError(reason instanceof Error ? reason.message : "PDF page dimensions could not be loaded.");
        setMetricsDocumentKey(layoutKey);
      }
    };
    void readPageSizes();
    return () => { cancelled = true; };
  }, [documentId, layoutKey, pageCount, status]);

  useEffect(() => {
    if (!active || status !== "ready" || !pageCount || !availableWidth || metricsDocumentKey !== layoutKey || restoredDocumentId.current === layoutKey) return;
    const page = Math.max(1, Math.min(pageCount, Math.round(readingState?.pdfPage ?? 1)));
    const scrollTop = Math.max(0, readingState?.scrollTop ?? 0);
    const scrollLeft = Math.max(0, readingState?.scrollLeft ?? 0);
    let firstFrame = 0;
    let secondFrame = 0;
    firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        const target = scroller.current;
        if (!target || !active) return;
        target.scrollLeft = scrollLeft;
        target.scrollTop = scrollTop;
        setCurrentPage(page);
        setPageInput(String(page));
        restoredDocumentId.current = layoutKey;
        if (pendingPageNavigation.current) {
          const requested = Math.max(1, Math.min(pageCount, Math.round(pendingPageNavigation.current)));
          pendingPageNavigation.current = null;
          setCurrentPage(requested); setPageInput(String(requested));
          pageElements.current.get(requested)?.scrollIntoView({ block: "start" });
        }
      });
    });
    return () => { window.cancelAnimationFrame(firstFrame); window.cancelAnimationFrame(secondFrame); };
  }, [active, availableWidth, documentId, layoutKey, metricsDocumentKey, pageCount, readingState?.pdfPage, readingState?.scrollLeft, readingState?.scrollTop, status]);

  useEffect(() => {
    const element = scroller.current;
    if (!element || !active || status !== "ready") return;
    const onScroll = () => emitReadingState();
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      element.removeEventListener("scroll", onScroll);
      emitReadingState(true);
    };
  }, [active, documentId, status]);

  useEffect(() => {
    const flush = () => { emitReadingState(true); closeDiagnostic("PDF state captured", { documentId }); };
    // Capture before the workspace-level unload handler serializes its layout.
    window.addEventListener("pagehide", flush, true);
    window.addEventListener("beforeunload", flush, true);
    return () => {
      window.removeEventListener("pagehide", flush, true);
      window.removeEventListener("beforeunload", flush, true);
    };
  }, [active, documentId, status]);

  useEffect(() => {
    const flush = () => { emitReadingState(true); closeDiagnostic("PDF state captured", { documentId }); };
    window.addEventListener("vellum:flush-pdf-reading-state", flush);
    return () => window.removeEventListener("vellum:flush-pdf-reading-state", flush);
  }, [active, documentId, status]);

  useEffect(() => {
    const root = scroller.current;
    if (!active || status !== "ready" || !pageCount || !root || !viewportReady || !availableWidth || metricsDocumentKey !== layoutKey) return;
    const generation = ++renderGeneration.current;
    let isEffectActive = true;
    const visiblePages = new Map<number, number>();
    const outputScale = Math.min(window.devicePixelRatio || 1, 2);
    const renderSpec = `${zoomMode === "manual" ? `zoom:${zoom}` : `${zoomMode}:${availableWidth}:${availableHeight}`}:${outputScale}`;

    const renderText = async (pageNumber: number, page: PDFPageProxy, viewport: ReturnType<PDFPageProxy["getViewport"]>, renderKey: string) => {
      const container = pageElements.current.get(pageNumber)?.querySelector<HTMLElement>(".pdf-text-layer");
      if (!container || container.dataset.renderKey === renderKey) return;
      container.style.setProperty("--total-scale-factor", String(viewport.scale));
      const existing = textLayers.current.get(pageNumber);
      if (existing) { existing.update({ viewport }); container.dataset.renderKey = renderKey; return; }
      const content = await page.getTextContent();
      if (!isEffectActive || renderTokens.current.get(pageNumber) !== generation) return;
      const layer = new TextLayer({ textContentSource: content, container, viewport });
      textLayers.current.set(pageNumber, layer);
      await layer.render();
      if (isEffectActive && renderTokens.current.get(pageNumber) === generation) container.dataset.renderKey = renderKey;
    };

    const renderPage = async (pageNumber: number) => {
      const pageElement = pageElements.current.get(pageNumber);
      const document = pdf.current;
      const canvas = pageElement?.querySelector("canvas");
      if (!isEffectActive || !document || !pageElement || !canvas) return;
      renderTokens.current.set(pageNumber, generation);
      try {
        let page = pages.current.get(pageNumber);
        if (!page) {
          page = await document.getPage(pageNumber);
          if (!isEffectActive || renderTokens.current.get(pageNumber) !== generation) { page.cleanup(); return; }
          pages.current.set(pageNumber, page);
        }
        const baseViewport = page.getViewport({ scale: 1 });
        const pageSize = { width: baseViewport.width, height: baseViewport.height };
        if (pageSizes.current[pageNumber]?.width !== pageSize.width || pageSizes.current[pageNumber]?.height !== pageSize.height) {
          pageSizes.current = { ...pageSizes.current, [pageNumber]: pageSize };
          setMetrics(pageSizes.current);
        }
        const scale = pageScale(pageNumber);
        const viewport = page.getViewport({ scale });
        if (!isEffectActive || renderTokens.current.get(pageNumber) !== generation) return;
        const renderKey = `${Math.round(viewport.width * 100)}:${Math.round(viewport.height * 100)}:${outputScale}`;
        if (canvas.dataset.renderKey === renderKey && canvas.width > 0) {
          canvas.dataset.renderSpec = renderSpec;
          await renderText(pageNumber, page, viewport, renderKey);
          return;
        }
        renderTasks.current.get(pageNumber)?.cancel();
        delete canvas.dataset.renderKey;
        delete canvas.dataset.renderSpec;
        canvas.width = Math.ceil(viewport.width * outputScale);
        canvas.height = Math.ceil(viewport.height * outputScale);
        canvas.style.width = `${Math.ceil(viewport.width)}px`;
        canvas.style.height = `${Math.ceil(viewport.height)}px`;
        pageElement.style.width = `${Math.ceil(viewport.width)}px`;
        pageElement.style.minHeight = `${Math.ceil(viewport.height)}px`;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Canvas rendering is unavailable.");
        const task = page.render({ canvas, canvasContext: context, viewport, transform: outputScale === 1 ? undefined : [outputScale, 0, 0, outputScale, 0, 0] });
        renderTasks.current.set(pageNumber, task);
        await task.promise;
        if (!isEffectActive || renderTokens.current.get(pageNumber) !== generation) return;
        canvas.dataset.renderKey = renderKey;
        canvas.dataset.renderSpec = renderSpec;
        renderTasks.current.delete(pageNumber);
        await renderText(pageNumber, page, viewport, renderKey);
      } catch (reason) {
        if (reason instanceof Error && reason.name === "RenderingCancelledException") return;
        if (isEffectActive && renderTokens.current.get(pageNumber) === generation) setPageError("A PDF page could not be rendered.");
      }
    };

    const updateCurrentPage = () => {
      const visible = [...visiblePages.entries()].filter(([, ratio]) => ratio > 0).sort((a, b) => b[1] - a[1])[0];
      if (!visible) return;
      setCurrentPage((previous) => previous === visible[0] ? previous : visible[0]);
    };

    const renderObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const pageNumber = Number((entry.target as HTMLElement).dataset.pageNumber);
        if (!pageNumber) continue;
        if (entry.isIntersecting) void renderPage(pageNumber);
        else releasePage(pageNumber);
      }
    }, { root, rootMargin: "900px 0px" });
    const visibilityObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) visiblePages.set(Number((entry.target as HTMLElement).dataset.pageNumber), entry.intersectionRatio);
      updateCurrentPage();
    }, { root, threshold: [0, .25, .5, .75, 1] });

    for (const pageElement of pageElements.current.values()) {
      renderObserver.observe(pageElement);
      visibilityObserver.observe(pageElement);
    }
    return () => {
      isEffectActive = false;
      renderObserver.disconnect();
      visibilityObserver.disconnect();
      for (const [pageNumber, task] of renderTasks.current) {
        renderTokens.current.delete(pageNumber);
        task.cancel();
        renderTasks.current.delete(pageNumber);
      }
    };
  }, [active, availableHeight, availableWidth, fitToWidth, layoutKey, metricsDocumentKey, pageCount, status, viewportReady, zoom, zoomMode]);

  useEffect(() => { setPageInput(String(currentPage)); }, [currentPage]);
  useEffect(() => { emitReadingState(); }, [currentPage, zoomMode, zoom]);

  const pageScale = (pageNumber: number) => {
    const size = metrics[pageNumber] ?? fallbackPageSize;
    if (zoomMode === "manual") return zoom;
    const widthScale = (Math.max(availableWidth, 1) - 24) / size.width;
    if (zoomMode === "fit-page") return Math.max(0.1, Math.min(widthScale, (Math.max(availableHeight, 1) - 24) / size.height));
    return Math.max(0.1, widthScale);
  };
  const pageStyle = (pageNumber: number) => {
    const size = metrics[pageNumber] ?? fallbackPageSize;
    const scale = pageScale(pageNumber);
    return { width: `${Math.ceil(size.width * scale)}px`, minHeight: `${Math.ceil(size.height * scale)}px` };
  };
  const goToPage = (requestedPage: number) => {
    const pageNumber = Math.max(1, Math.min(pageCount, Math.round(requestedPage)));
    if (!pageNumber) return;
    setCurrentPage(pageNumber);
    pageElements.current.get(pageNumber)?.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  useEffect(() => {
    const navigate = (event: Event) => {
      const detail = (event as CustomEvent<{ documentId: string; page: number; tabId?: string }>).detail;
      if (detail?.documentId !== documentId || (detail.tabId && detail.tabId !== tabId)) return;
      pendingPageNavigation.current = detail.page;
      if (active && status === "ready" && pageCount && restoredDocumentId.current === layoutKey) { goToPage(detail.page); pendingPageNavigation.current = null; }
    };
    window.addEventListener("vellum:pdf-go-to-page", navigate);
    if (active && status === "ready" && pageCount && restoredDocumentId.current === layoutKey && pendingPageNavigation.current) { goToPage(pendingPageNavigation.current); pendingPageNavigation.current = null; }
    return () => window.removeEventListener("vellum:pdf-go-to-page", navigate);
  }, [active, documentId, layoutKey, pageCount, status]);
  const annotationsByPage = useMemo(() => {
    const map = new Map<number, PdfAnnotation[]>();
    for (const annotation of annotations) map.set(annotation.pageNumber, [...(map.get(annotation.pageNumber) ?? []), annotation]);
    return map;
  }, [annotations]);
  const captureSelection = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) { setSelectionMenu(null); return; }
    const elementFor = (node: Node | null) => node && (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)?.closest<HTMLElement>(".pdf-page");
    const page = elementFor(selection.anchorNode);
    if (!page || page !== elementFor(selection.focusNode) || !viewer.current?.contains(page)) { setSelectionMenu(null); return; }
    const pageNumber = Number(page.dataset.pageNumber);
    const bounds = page.getBoundingClientRect();
    const text = selection.toString().trim();
    if (!text || text.length > 20_000 || !bounds.width || !bounds.height) { setSelectionMenu(null); return; }
    const rects = relativeSelectionRects(bounds, [...selection.getRangeAt(0).getClientRects()]);
    if (!rects.length) { setSelectionMenu(null); return; }
    const first = selection.getRangeAt(0).getBoundingClientRect();
    setSelectionMenu({ pageNumber, text, rects, x: Math.max(8, Math.min(first.left, window.innerWidth - 350)), y: Math.max(8, Math.min(first.bottom + 8, window.innerHeight - 98)) });
  };
  const copy = async (value: string) => {
    try { await navigator.clipboard.writeText(value); setSelectionMenu(null); }
    catch (reason) { setAnnotationError(`Unable to copy: ${String(reason)}`); }
  };
  const reference = (pageNumber: number) => `[${title.replace(/[\]\\]/g, "\\$&")}, p. ${pageNumber}](vellum-pdf/${documentId}#page=${pageNumber})`;
  const createAnnotation = async (kind: "highlight" | "underline", color: PdfAnnotationColor, editComment = false) => {
    if (!selectionMenu) return;
    try {
      const item = await pdfAnnotationsRepository.create({ documentId, pageNumber: selectionMenu.pageNumber, kind, color, selectedText: selectionMenu.text, comment: "", rects: selectionMenu.rects });
      setAnnotations((current) => [...current, item]); setSelectionMenu(null); window.getSelection()?.removeAllRanges(); setAnnotationError("");
      window.dispatchEvent(new CustomEvent("vellum:pdf-annotations-changed", { detail: { documentId } }));
      if (editComment) { setEditingAnnotation(item.id); setDraftComment(""); setDraftColor(color); setAnnotationsOpen(true); }
    } catch (reason) { setAnnotationError(String(reason)); }
  };
  const editAnnotation = (item: PdfAnnotation) => { setEditingAnnotation(item.id); setDraftComment(item.comment); setDraftColor(item.color); setAnnotationsOpen(true); setSelectionMenu(null); };
  const saveAnnotation = async () => {
    if (!editingAnnotation) return;
    try { const updated = await pdfAnnotationsRepository.update(editingAnnotation, draftColor, draftComment); setAnnotations((items) => items.map((item) => item.id === updated.id ? updated : item)); setEditingAnnotation(null); setAnnotationError(""); window.dispatchEvent(new CustomEvent("vellum:pdf-annotations-changed", { detail: { documentId } })); }
    catch (reason) { setAnnotationError(String(reason)); }
  };
  const deleteAnnotation = async (id: string) => {
    try { await pdfAnnotationsRepository.delete(id); setAnnotations((items) => items.filter((item) => item.id !== id)); setEditingAnnotation(null); setAnnotationError(""); window.dispatchEvent(new CustomEvent("vellum:pdf-annotations-changed", { detail: { documentId } })); }
    catch (reason) { setAnnotationError(String(reason)); }
  };
  const commitPageInput = () => {
    const requestedPage = Number(pageInput);
    if (Number.isFinite(requestedPage)) goToPage(requestedPage);
    else setPageInput(String(currentPage));
  };
  const changeZoom = (change: number) => {
    const scrollElement = scroller.current;
    const baseZoom = pageScale(currentPage);
    const nextZoom = Math.round(Math.max(minimumZoom, Math.min(maximumZoom, baseZoom + change)) * 100) / 100;
    if (scrollElement) {
      const anchorX = scrollElement.clientWidth / 2;
      const anchorY = scrollElement.clientHeight / 2;
      const scrollLeft = scrollElement.scrollLeft;
      const scrollTop = scrollElement.scrollTop;
      const ratio = nextZoom / baseZoom;
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        const target = scroller.current;
        if (!target) return;
        target.scrollLeft = Math.max(0, (scrollLeft + anchorX) * ratio - anchorX);
        target.scrollTop = Math.max(0, (scrollTop + anchorY) * ratio - anchorY);
      }));
    }
    setZoomMode("manual");
    setZoom(nextZoom);
  };

  useEffect(() => {
    const element = viewer.current;
    const scrollElement = scroller.current;
    if (!element || !scrollElement || status !== "ready") return;
    const clearSettleTimer = () => {
      if (zoomSettleTimer.current !== null) window.clearTimeout(zoomSettleTimer.current);
      zoomSettleTimer.current = null;
    };
    const finishGesture = () => {
      clearSettleTimer();
      const gesture = zoomGesture.current;
      if (!gesture) return;
      zoomGesture.current = null;
      setGestureZoom(null);
      setZoomMode("manual");
      setZoom(gesture.currentZoom);
      const ratio = gesture.currentZoom / gesture.baseZoom;
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        const target = scroller.current;
        if (!target) return;
        target.scrollLeft = Math.max(0, (gesture.scrollLeft + gesture.clientX) * ratio - gesture.clientX);
        target.scrollTop = Math.max(0, (gesture.scrollTop + gesture.clientY) * ratio - gesture.clientY);
      }));
    };
    const scheduleFinish = () => {
      clearSettleTimer();
      zoomSettleTimer.current = window.setTimeout(finishGesture, 140);
    };
    const beginGesture = (clientX: number, clientY: number) => {
      if (zoomGesture.current) return zoomGesture.current;
      const bounds = scrollElement.getBoundingClientRect();
      const baseZoom = zoomMode === "manual" ? zoom : pageScale(currentPage);
      const gesture = {
        baseZoom,
        currentZoom: baseZoom,
        clientX: Math.max(0, Math.min(bounds.width, clientX - bounds.left)),
        clientY: Math.max(0, Math.min(bounds.height, clientY - bounds.top)),
        scrollLeft: scrollElement.scrollLeft,
        scrollTop: scrollElement.scrollTop,
      };
      zoomGesture.current = gesture;
      return gesture;
    };
    const updateGesture = (nextZoom: number) => {
      const gesture = zoomGesture.current;
      if (!gesture) return;
      gesture.currentZoom = Math.round(Math.max(minimumZoom, Math.min(maximumZoom, nextZoom)) * 100) / 100;
      setGestureZoom(gesture.currentZoom);
      scheduleFinish();
    };
    const onWheel = (event: WheelEvent) => {
      if (webkitGestureActive.current || (!event.ctrlKey && !event.metaKey)) return;
      event.preventDefault();
      const gesture = beginGesture(event.clientX, event.clientY);
      updateGesture(gesture.currentZoom * Math.exp(-event.deltaY * 0.0025));
    };
    const onGestureStart = (event: Event) => {
      const gestureEvent = event as Event & { clientX: number; clientY: number };
      webkitGestureActive.current = true;
      event.preventDefault();
      beginGesture(gestureEvent.clientX, gestureEvent.clientY);
      clearSettleTimer();
    };
    const onGestureChange = (event: Event) => {
      const gestureEvent = event as Event & { scale: number; clientX: number; clientY: number };
      event.preventDefault();
      const gesture = beginGesture(gestureEvent.clientX, gestureEvent.clientY);
      updateGesture(gesture.baseZoom * gestureEvent.scale);
    };
    const onGestureEnd = (event: Event) => {
      event.preventDefault();
      webkitGestureActive.current = false;
      finishGesture();
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    element.addEventListener("gesturestart", onGestureStart, { passive: false });
    element.addEventListener("gesturechange", onGestureChange, { passive: false });
    element.addEventListener("gestureend", onGestureEnd, { passive: false });
    return () => {
      clearSettleTimer();
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("gesturestart", onGestureStart);
      element.removeEventListener("gesturechange", onGestureChange);
      element.removeEventListener("gestureend", onGestureEnd);
    };
  }, [active, availableHeight, availableWidth, currentPage, metrics, status, zoom, zoomMode]);

  const gestureScale = gestureZoom === null || !zoomGesture.current ? 1 : gestureZoom / zoomGesture.current.baseZoom;
  const gestureOrigin = zoomGesture.current ? `${zoomGesture.current.clientX + zoomGesture.current.scrollLeft}px ${zoomGesture.current.clientY + zoomGesture.current.scrollTop}px` : undefined;
  const widestPage = Math.max(fallbackPageSize.width * pageScale(currentPage), ...Object.entries(metrics).map(([pageNumber, size]) => size.width * pageScale(Number(pageNumber))));
  const documentWidth = Math.max(availableWidth, Math.ceil(widestPage) + 24);
  const documentStyle = { width: `${documentWidth}px`, minWidth: `${documentWidth}px`, ...(gestureZoom !== null ? { transform: `scale(${gestureScale})`, transformOrigin: gestureOrigin } : {}) };

  return <div className="pdf-viewer" ref={viewer} aria-label={`PDF viewer: ${title}`}>
    <div className="pdf-scroll-container" ref={scroller} onPointerUp={captureSelection}>
      {status === "ready" && <div className={`pdf-pages ${gestureZoom !== null ? "is-gesture-zooming" : ""}`} style={documentStyle} aria-label={`${title}, ${pageCount} pages`}>
        {Array.from({ length: pageCount }, (_, index) => {
          const pageNumber = index + 1;
          return <div key={pageNumber} ref={(element) => { if (element) pageElements.current.set(pageNumber, element); else pageElements.current.delete(pageNumber); }} className="pdf-page" data-page-number={pageNumber} style={pageStyle(pageNumber)}><canvas aria-label={`${title}, page ${pageNumber}`} /><div className="pdf-annotation-layer" data-theme-selector="pdf-annotation-layer">{(annotationsByPage.get(pageNumber) ?? []).flatMap((annotation) => annotation.rects.map((rect, index) => <button key={`${annotation.id}:${index}`} type="button" className={`pdf-annotation-mark is-${annotation.kind} is-${annotation.color}`} data-annotation-color={annotation.color} data-annotation-kind={annotation.kind} style={annotationRectStyle(rect)} title={`${annotation.kind}: ${annotation.selectedText}`} aria-label={`Edit ${annotation.kind} on page ${pageNumber}`} onClick={() => editAnnotation(annotation)} />))}</div><div className="textLayer pdf-text-layer" aria-label={`Selectable text, page ${pageNumber}`} /></div>;
        })}
      </div>}
      {status === "loading" && <p className="pdf-viewer-status" role="status">Loading PDF…</p>}
      {status === "error" && <p className="pdf-viewer-status" role="alert">{error}</p>}
    </div>
    {selectionMenu && <div className="pdf-selection-menu" role="menu" style={{ left: selectionMenu.x, top: selectionMenu.y }} onPointerDown={(event) => event.preventDefault()}>
      <button type="button" role="menuitem" title="Highlight selection" onClick={() => void createAnnotation("highlight", "yellow")}><Highlighter size={14} />Highlight</button>
      <div className="pdf-annotation-colors" aria-label="Highlight color">{annotationColors.map((color) => <button key={color} type="button" className={`pdf-color-swatch is-${color}`} aria-label={`${color} highlight`} onClick={() => void createAnnotation("highlight", color)} />)}</div>
      <button type="button" role="menuitem" onClick={() => void createAnnotation("underline", "blue")}><Underline size={14} />Underline</button>
      <button type="button" role="menuitem" onClick={() => void createAnnotation("highlight", "yellow", true)}><MessageSquare size={14} />Comment</button>
      <button type="button" role="menuitem" onClick={() => void copy(selectionMenu.text)}><Copy size={14} />Copy text</button>
      <button type="button" role="menuitem" onClick={() => void copy(reference(selectionMenu.pageNumber))}>Copy page reference</button>
      <button type="button" role="menuitem" onClick={() => void copy(`${selectionMenu.text.split("\n").map((line) => `> ${line}`).join("\n")}\n\n${reference(selectionMenu.pageNumber)}`)}>Copy as Markdown quote</button>
    </div>}
    {status === "ready" && <div className="pdf-toolbar" aria-label="PDF navigation and zoom controls">
      <div className="pdf-toolbar-group pdf-page-navigation">
        <button type="button" className="pdf-toolbar-button" onClick={() => goToPage(currentPage - 1)} disabled={currentPage <= 1} aria-label="Previous page"><ChevronLeft size={15} /></button>
        <label className="pdf-page-input-label"><input value={pageInput} inputMode="numeric" onChange={(event) => setPageInput(event.target.value)} onBlur={commitPageInput} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commitPageInput(); } }} aria-label="Page number" /></label>
        <span className="pdf-page-count">of {pageCount}</span>
        <button type="button" className="pdf-toolbar-button" onClick={() => goToPage(currentPage + 1)} disabled={currentPage >= pageCount} aria-label="Next page"><ChevronRight size={15} /></button>
      </div>
      <div className="pdf-toolbar-group pdf-zoom-controls">
        <button type="button" className="pdf-toolbar-button" onClick={() => changeZoom(-zoomStep)} disabled={zoomMode === "manual" && zoom <= minimumZoom} aria-label="Zoom out"><Minus size={15} /></button>
        <span className="pdf-zoom-value" aria-live="polite">{Math.round((gestureZoom ?? pageScale(currentPage)) * 100)}%</span>
        <button type="button" className="pdf-toolbar-button" onClick={() => changeZoom(zoomStep)} disabled={zoomMode === "manual" && zoom >= maximumZoom} aria-label="Zoom in"><Plus size={15} /></button>
        <button type="button" className={`pdf-fit-button ${zoomMode === "fit-page" ? "is-active" : ""}`} onClick={() => setZoomMode("fit-page")} aria-pressed={zoomMode === "fit-page"}><Maximize size={14} /><span>Fit page</span></button>
        <button type="button" className={`pdf-fit-button ${zoomMode === "fit-width" ? "is-active" : ""}`} onClick={() => setZoomMode("fit-width")} aria-pressed={zoomMode === "fit-width"}><Maximize size={14} /><span>Fit width</span></button>
        <button type="button" className={`pdf-fit-button ${annotationsOpen ? "is-active" : ""}`} onClick={() => setAnnotationsOpen((open) => !open)} aria-label="Annotations" aria-expanded={annotationsOpen} title="Annotations"><List size={15} /><span>{annotations.length || ""}</span></button>
      </div>
    </div>}
    {annotationsOpen && <aside className="pdf-annotation-list" aria-label="PDF annotations"><header><strong>Annotations</strong><button type="button" className="icon-button" onClick={() => setAnnotationsOpen(false)} aria-label="Close annotations"><X size={14} /></button></header>{annotations.length ? annotations.map((item) => <div key={item.id} className="pdf-annotation-item" data-annotation-color={item.color}><button type="button" className="pdf-annotation-jump" onClick={() => goToPage(item.pageNumber)}><small>Page {item.pageNumber} · {item.kind}</small><span>{item.selectedText}</span>{item.comment.trim() && <em>{item.comment}</em>}</button><button type="button" className="pdf-annotation-edit-button" onClick={() => editAnnotation(item)}>Edit</button>{editingAnnotation === item.id && <div className="pdf-annotation-editor"><div className="pdf-annotation-colors">{annotationColors.map((color) => <button key={color} type="button" className={`pdf-color-swatch is-${color} ${draftColor === color ? "is-selected" : ""}`} aria-label={`${color} annotation`} aria-pressed={draftColor === color} onClick={() => setDraftColor(color)} />)}</div><textarea autoFocus aria-label="Comment" placeholder="Add a comment" value={draftComment} onChange={(event) => setDraftComment(event.target.value)} maxLength={20000} /><div><button type="button" onClick={() => void saveAnnotation()}>Save</button><button type="button" onClick={() => void deleteAnnotation(item.id)}>Remove</button></div></div>}</div>) : <p>No annotations yet.</p>}</aside>}
    {annotationError && <p className="pdf-render-error" role="alert">{annotationError}</p>}
    {pageError && <p className="pdf-render-error" role="alert">{pageError}</p>}
  </div>;
}
