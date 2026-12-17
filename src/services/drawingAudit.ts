import {
  AUDIT_STANDARDS,
  PRIORITY_ORDER,
  WELDING_STANDARDS,
  formatAuditReportToMarkdown,
  normalizeExecutiveSummary,
  type AuditFinding,
  type AuditProgress,
  type AuditStandard,
  type DefinedDatumInfo,
  type DrawingAuditReport,
  type FeatureControlFrameInfo,
  type WeldingStandard,
} from '../types/audit';
import { PDFDocument } from 'pdf-lib';
import { pdfjsLib } from '../utils/pdfHelpers';

const DIRECT_PDF_MAX_BYTES = 14 * 1024 * 1024; // 14 MB direct PDF threshold
const MIN_RENDER_DPI = 300;
const MIN_LONG_EDGE_PX = 4000;
const MAX_CANVAS_EDGE_PX = 12000;
const MAX_CANVAS_AREA_PX = 64_000_000;
const MAX_RENDERED_IMAGE_BASE64_BYTES = 18 * 1024 * 1024; // Keep well under Gemini inline & 45 MB Express JSON limits

export class AuditAuthRequiredError extends Error {
  constructor(message = 'Workspace access required. Please enter the access code to continue.') {
    super(message);
    this.name = 'AuditAuthRequiredError';
  }
}

interface AuditRequestPayload {
  fileName: string;
  pageCount: number;
  sheetNumber?: number;
  totalPages?: number;
  standard: AuditStandard;
  isAssembly?: boolean;
  isWelded?: boolean;
  weldingStandard?: WeldingStandard | null;
  sheet1Summary?: string;
  pageText?: string;
  titleBlockText?: string;
  pdfBase64?: string;
  pageImages?: Array<{ pageNumber: number; mimeType: string; data: string }>;
  reasoningDepth: 'standard' | 'deep';
  mockReplay?: boolean;
}

interface Sheet1SummaryRequestPayload {
  fileName: string;
  totalPages: number;
  pageText?: string;
  pdfBase64?: string;
  pageImages?: Array<{ pageNumber: number; mimeType: string; data: string }>;
  mockReplay?: boolean;
}

interface ReconcileFindingsRequestPayload {
  drawingName: string;
  fileName: string;
  totalPages: number;
  standard: AuditStandard;
  isAssembly?: boolean;
  isWelded?: boolean;
  weldingStandard?: WeldingStandard | null;
  sheet1Summary?: string;
  findings: AuditFinding[];
  definedDatums?: DefinedDatumInfo[];
  featureControlFrames?: FeatureControlFrameInfo[];
  reasoningDepth: 'standard' | 'deep';
  mockReplay?: boolean;
}

interface ReconcileFindingsResponse {
  findings: AuditFinding[];
  executive_summary: string;
  markdown: string;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Drawing analysis cancelled.', 'AbortError');
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  return bytesToBase64(new Uint8Array(buffer));
}

interface ExtractedPageText {
  fullText: string;
  titleBlockText: string;
}

async function extractPageTextLayer(
  pdf: Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>,
  pageNumber: number,
): Promise<ExtractedPageText> {
  try {
    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const textContent = await page.getTextContent();

    interface PositionedText {
      str: string;
      x: number;
      y: number;
      h: number;
    }

    const positioned: PositionedText[] = [];
    for (const rawItem of textContent.items) {
      if (!('str' in rawItem) || typeof rawItem.str !== 'string') continue;
      const trimmed = rawItem.str.trim();
      if (!trimmed) continue;

      const transform =
        'transform' in rawItem && Array.isArray(rawItem.transform) && rawItem.transform.length >= 6
          ? pdfjsLib.Util.transform(viewport.transform, rawItem.transform as number[])
          : null;
      const x = transform ? transform[4] : 0;
      const y = transform ? transform[5] : 0;
      const h =
        'height' in rawItem && typeof rawItem.height === 'number' && rawItem.height > 0
          ? rawItem.height
          : 10;

      positioned.push({ str: trimmed, x, y, h });
    }

    if (positioned.length === 0) {
      return { fullText: '', titleBlockText: '' };
    }

    const formatLines = (items: PositionedText[]): string => {
      if (items.length === 0) return '';
      const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
      const lines: Array<{ y: number; h: number; items: PositionedText[] }> = [];

      for (const item of sorted) {
        const lastLine = lines[lines.length - 1];
        const yTolerance = lastLine ? Math.max(4, Math.min(lastLine.h, item.h) * 0.65) : 4;
        if (lastLine && Math.abs(item.y - lastLine.y) <= yTolerance) {
          lastLine.items.push(item);
        } else {
          lines.push({ y: item.y, h: item.h, items: [item] });
        }
      }

      return lines
        .map((line) =>
          line.items
            .sort((a, b) => a.x - b.x)
            .map((it) => it.str)
            .join(' '),
        )
        .filter(Boolean)
        .join('\n');
    };

    const fullText = formatLines(positioned);
    // Title block (bottom-right) and adjacent tolerance tables (bottom band) sit in the lower portion of the sheet
    const bottomThreshold = viewport.height * 0.65;
    const titleBlockItems = positioned.filter((it) => it.y >= bottomThreshold);
    const titleBlockText = formatLines(titleBlockItems);

    return { fullText, titleBlockText };
  } catch {
    return { fullText: '', titleBlockText: '' };
  }
}

async function extractSinglePdfPageBase64(
  sourcePdfDoc: PDFDocument,
  pageNumber: number,
): Promise<string | null> {
  try {
    const singlePageDoc = await PDFDocument.create();
    const [copiedPage] = await singlePageDoc.copyPages(sourcePdfDoc, [pageNumber - 1]);
    singlePageDoc.addPage(copiedPage);
    const pageBytes = await singlePageDoc.save();
    if (pageBytes.byteLength === 0 || pageBytes.byteLength > DIRECT_PDF_MAX_BYTES) {
      return null;
    }
    return bytesToBase64(pageBytes);
  } catch {
    return null;
  }
}

async function renderLoadedPdfPageAsImage(
  pdf: Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>,
  pageNumber: number,
): Promise<{ pageNumber: number; mimeType: string; data: string }> {
  const page = await pdf.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const baseWidth = Math.max(baseViewport.width, 1);
  const baseHeight = Math.max(baseViewport.height, 1);
  const longSide = Math.max(baseWidth, baseHeight);

  // Render at least 300 DPI (300 / 72) and at least 4000 px on the long side,
  // constrained only by browser-safe canvas dimensions/area.
  const minDpiScale = MIN_RENDER_DPI / 72;
  const minLongEdgeScale = MIN_LONG_EDGE_PX / longSide;
  const maxEdgeScale = MAX_CANVAS_EDGE_PX / longSide;
  const maxAreaScale = Math.sqrt(MAX_CANVAS_AREA_PX / (baseWidth * baseHeight));
  const maxSafeScale = Math.min(maxEdgeScale, maxAreaScale);

  let scale = Math.min(Math.max(minDpiScale, minLongEdgeScale), maxSafeScale);
  scale = Math.max(scale, 1);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));

    try {
      await page.render({ canvas, viewport }).promise;
      const dataUrl = canvas.toDataURL('image/png');
      const base64 = dataUrl.split(',')[1] ?? '';

      if (base64.length <= MAX_RENDERED_IMAGE_BASE64_BYTES || attempt === 2) {
        return {
          pageNumber,
          mimeType: 'image/png',
          data: base64,
        };
      }

      // Reduce scale only if the PNG exceeds the payload limit, keeping at least MIN_LONG_EDGE_PX when possible
      const ratio = Math.sqrt(MAX_RENDERED_IMAGE_BASE64_BYTES / base64.length) * 0.92;
      const nextScale = scale * ratio;
      scale =
        attempt === 0
          ? Math.max(minLongEdgeScale, nextScale)
          : Math.max(1, nextScale);
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  throw new Error(`Unable to render sheet ${pageNumber} within image transfer limits.`);
}

async function postAuditRequest(
  payload: AuditRequestPayload,
  signal?: AbortSignal,
  authToken?: string | null,
  auditSessionToken?: string | null,
): Promise<DrawingAuditReport> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  if (auditSessionToken) {
    headers['X-Audit-Session'] = auditSessionToken;
  }

  const response = await fetch('/api/audit', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal,
  });

  const data = (await response.json().catch(() => ({}))) as Partial<DrawingAuditReport> & {
    error?: string;
  };

  if (response.status === 401) {
    throw new AuditAuthRequiredError(
      data.error || 'Workspace access required. Please enter the access code to continue.',
    );
  }

  if (!response.ok) {
    throw new Error(
      data.error || `Drawing analysis failed with status ${response.status}. Please try again.`,
    );
  }

  if (!data.drawingName || !Array.isArray(data.findings) || typeof data.markdown !== 'string') {
    throw new Error('Server returned an incomplete audit report. Please retry the analysis.');
  }

  const normalizedSummary = normalizeExecutiveSummary(
    data.executive_summary || data.generalAssessment || '',
  );

  return {
    ...(data as DrawingAuditReport),
    executive_summary: normalizedSummary,
    generalAssessment: normalizedSummary,
  };
}

async function postSheet1SummaryRequest(
  payload: Sheet1SummaryRequestPayload,
  signal?: AbortSignal,
  authToken?: string | null,
): Promise<{ summaryText: string; auditSessionToken?: string }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }

  const response = await fetch('/api/audit/sheet1-summary', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal,
  });

  const data = (await response.json().catch(() => ({}))) as {
    summaryText?: string;
    auditSessionToken?: string;
    error?: string;
  };

  if (response.status === 401) {
    throw new AuditAuthRequiredError(
      data.error || 'Workspace access required. Please enter the access code to continue.',
    );
  }

  if (!response.ok) {
    throw new Error(
      data.error || `Sheet 1 summary extraction failed with status ${response.status}. Please try again.`,
    );
  }

  return {
    summaryText: typeof data.summaryText === 'string' ? data.summaryText.trim() : '',
    auditSessionToken:
      typeof data.auditSessionToken === 'string' && data.auditSessionToken.trim()
        ? data.auditSessionToken.trim()
        : undefined,
  };
}

async function postReconcileFindingsRequest(
  payload: ReconcileFindingsRequestPayload,
  signal?: AbortSignal,
  authToken?: string | null,
  auditSessionToken?: string | null,
): Promise<ReconcileFindingsResponse> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  if (auditSessionToken) {
    headers['X-Audit-Session'] = auditSessionToken;
  }

  const response = await fetch('/api/audit/reconcile', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal,
  });

  const data = (await response.json().catch(() => ({}))) as Partial<ReconcileFindingsResponse> & {
    error?: string;
  };

  if (response.status === 401) {
    throw new AuditAuthRequiredError(
      data.error || 'Workspace access required. Please enter the access code to continue.',
    );
  }

  if (!response.ok) {
    throw new Error(
      data.error || `Cross-sheet finding reconciliation failed with status ${response.status}. Please try again.`,
    );
  }

  if (!Array.isArray(data.findings) || typeof data.markdown !== 'string') {
    throw new Error('Server returned an incomplete reconciliation response. Please retry the analysis.');
  }

  return {
    findings: data.findings,
    executive_summary: normalizeExecutiveSummary(data.executive_summary || ''),
    markdown: data.markdown,
  };
}

function buildMultiPageAssessment(
  totalPages: number,
  findings: AuditFinding[],
  sheetAssessments: string[],
  rulebookLabel: string,
): string {
  const p0 = findings.filter((f) => f.priority === 'P0').length;
  const p1 = findings.filter((f) => f.priority === 'P1').length;
  const p2 = findings.filter((f) => f.priority === 'P2').length;
  const p3 = findings.filter((f) => f.priority === 'P3').length;

  const breakdown: string[] = [];
  if (p0 > 0) breakdown.push(`${p0} critical (P0)`);
  if (p1 > 0) breakdown.push(`${p1} major (P1)`);
  if (p2 > 0) breakdown.push(`${p2} minor (P2)`);
  if (p3 > 0) breakdown.push(`${p3} suggestion (P3)`);

  const overview =
    findings.length === 0
      ? `Completed ${rulebookLabel} review across all ${totalPages} drawing sheets with no actionable issues identified.`
      : `Completed ${rulebookLabel} review across all ${totalPages} drawing sheets, identifying ${findings.length} actionable ${findings.length === 1 ? 'finding' : 'findings'} (${breakdown.join(', ')}).`;

  const leadSummary = sheetAssessments
    .map((item) => normalizeExecutiveSummary(item))
    .find((item) => item.length > 0);
  return normalizeExecutiveSummary(leadSummary ? `${overview} ${leadSummary}` : overview);
}

export async function analyzeDrawingPdf(
  file: File,
  options?: {
    pageCount?: number;
    standard?: AuditStandard;
    isAssembly?: boolean;
    isWelded?: boolean;
    weldingStandard?: WeldingStandard | null;
    reasoningDepth?: 'standard' | 'deep';
    mockReplay?: boolean;
    authToken?: string | null;
    signal?: AbortSignal;
    onProgress?: (progress: AuditProgress) => void;
  },
): Promise<DrawingAuditReport> {
  const standard: AuditStandard = options?.standard ?? 'ASME Y14.5-2018';
  const isAssembly = Boolean(options?.isAssembly);
  const isWelded = isAssembly && Boolean(options?.isWelded);
  const weldingStandard: WeldingStandard | null =
    isWelded && options?.weldingStandard ? options.weldingStandard : null;
  const activeScopeLabel = weldingStandard
    ? `${standard} + ${weldingStandard}`
    : isAssembly
      ? `${standard} (Assembly & BOM)`
      : standard;
  const reasoningDepth = options?.reasoningDepth ?? 'deep';
  const mockReplay = Boolean(import.meta.env.DEV && options?.mockReplay);
  const authToken = options?.authToken ?? null;
  const signal = options?.signal;
  const emitProgress = (progress: AuditProgress) => {
    if (!signal?.aborted) {
      options?.onProgress?.(progress);
    }
  };

  throwIfAborted(signal);

  // Load PDF once via PDF.js to inspect authoritative page count, extract text layers, and prepare sheets incrementally
  const buffer = await file.arrayBuffer();
  throwIfAborted(signal);

  const rawBytes = new Uint8Array(buffer);
  const loadingTask = pdfjsLib.getDocument({ data: rawBytes.slice() });
  const pdf = await loadingTask.promise;

  try {
    const totalPages = Math.max(1, pdf.numPages);

    // Direct-PDF path for single-page drawings under the size threshold (with PDF.js text layer extracted)
    if (totalPages === 1 && file.size <= DIRECT_PDF_MAX_BYTES) {
      emitProgress({
        totalPages: 1,
        processedPages: 0,
        currentPage: 1,
        percent: 15,
        stage: 'preparing',
        statusText: 'Preparing sheet 1 of 1 and extracting PDF text layer...',
      });

      const page1TextLayer = await extractPageTextLayer(pdf, 1);
      throwIfAborted(signal);

      const pdfBase64 = bytesToBase64(rawBytes);
      throwIfAborted(signal);

      emitProgress({
        totalPages: 1,
        processedPages: 0,
        currentPage: 1,
        percent: 28,
        stage: 'auditing',
        statusText: `Auditing sheet 1 of 1 against ${activeScopeLabel}...`,
      });

      const report = await postAuditRequest(
        {
          fileName: file.name,
          pageCount: 1,
          standard,
          isAssembly,
          isWelded,
          weldingStandard,
          ...(page1TextLayer.fullText ? { pageText: page1TextLayer.fullText } : {}),
          ...(page1TextLayer.titleBlockText ? { titleBlockText: page1TextLayer.titleBlockText } : {}),
          pdfBase64,
          reasoningDepth,
          ...(mockReplay ? { mockReplay: true } : {}),
        },
        signal,
        authToken,
      );

      emitProgress({
        totalPages: 1,
        processedPages: 1,
        currentPage: 1,
        percent: 100,
        stage: 'finalizing',
        statusText: 'Completed sheet 1 of 1',
      });

      return report;
    }

    // Single-page large PDF (> 14 MB) or Multi-page engineering drawing:
    // Process sheet-by-sheet so the progress bar tracks real per-sheet completion
    const allFindings: AuditFinding[] = [];
    const allDefinedDatums: DefinedDatumInfo[] = [];
    const allFeatureControlFrames: FeatureControlFrameInfo[] = [];
    const sheetAssessments: string[] = [];
    let resolvedDrawingName = file.name;
    let modelUsed = 'gemini-4-hydrogen';
    let ruleCount =
      AUDIT_STANDARDS[standard].ruleCount +
      (weldingStandard ? WELDING_STANDARDS[weldingStandard].ruleCount : 0);
    let rulebookVersion: string = weldingStandard
      ? `${standard} + ${weldingStandard}`
      : standard;

    let sourcePdfDoc: PDFDocument | null = null;
    if (totalPages > 1) {
      try {
        sourcePdfDoc = await PDFDocument.load(rawBytes, { ignoreEncryption: true });
      } catch {
        sourcePdfDoc = null;
      }
    }

    let sheet1PdfBase64: string | null = null;
    let sheet1RenderedPage: { pageNumber: number; mimeType: string; data: string } | null = null;
    let sheet1TextLayer: ExtractedPageText = { fullText: '', titleBlockText: '' };
    let sheet1Summary = '';
    let auditSessionToken: string | undefined;

    if (totalPages > 1) {
      throwIfAborted(signal);
      emitProgress({
        totalPages,
        processedPages: 0,
        currentPage: 1,
        percent: 2,
        stage: 'preparing',
        statusText: 'Extracting Sheet 1 summary (title block, datums, notes, tolerances)...',
      });

      sheet1TextLayer = await extractPageTextLayer(pdf, 1);
      throwIfAborted(signal);

      sheet1PdfBase64 = sourcePdfDoc
        ? await extractSinglePdfPageBase64(sourcePdfDoc, 1)
        : null;
      throwIfAborted(signal);

      sheet1RenderedPage = sheet1PdfBase64
        ? null
        : await renderLoadedPdfPageAsImage(pdf, 1);
      throwIfAborted(signal);

      const sheet1SummaryResult = await postSheet1SummaryRequest(
        {
          fileName: file.name,
          totalPages,
          ...(sheet1TextLayer.fullText ? { pageText: sheet1TextLayer.fullText } : {}),
          ...(sheet1PdfBase64
            ? { pdfBase64: sheet1PdfBase64 }
            : { pageImages: sheet1RenderedPage ? [sheet1RenderedPage] : undefined }),
          ...(mockReplay ? { mockReplay: true } : {}),
        },
        signal,
        authToken,
      );
      sheet1Summary = sheet1SummaryResult.summaryText;
      auditSessionToken = sheet1SummaryResult.auditSessionToken;
      throwIfAborted(signal);
    }

    const sheetProgressCap = totalPages > 1 ? 94 : 100;

    for (let pageNum = 1; pageNum <= totalPages; pageNum += 1) {
      throwIfAborted(signal);

      const renderPercent = Math.min(
        sheetProgressCap - 1,
        Math.max(4, Math.round(((pageNum - 1 + 0.08) / totalPages) * sheetProgressCap)),
      );
      emitProgress({
        totalPages,
        processedPages: pageNum - 1,
        currentPage: pageNum,
        percent: renderPercent,
        stage: 'rendering',
        statusText: `Preparing sheet ${pageNum} of ${totalPages}...`,
      });

      const pageTextLayer =
        pageNum === 1 && totalPages > 1
          ? sheet1TextLayer
          : await extractPageTextLayer(pdf, pageNum);
      throwIfAborted(signal);

      const pagePdfBase64 =
        pageNum === 1 && totalPages > 1
          ? sheet1PdfBase64
          : sourcePdfDoc
            ? await extractSinglePdfPageBase64(sourcePdfDoc, pageNum)
            : null;
      throwIfAborted(signal);

      const renderedPage =
        pageNum === 1 && totalPages > 1
          ? sheet1RenderedPage
          : pagePdfBase64
            ? null
            : await renderLoadedPdfPageAsImage(pdf, pageNum);
      throwIfAborted(signal);

      const auditStartPercent = Math.min(
        sheetProgressCap - 1,
        Math.max(renderPercent + 1, Math.round(((pageNum - 1 + 0.22) / totalPages) * sheetProgressCap)),
      );
      emitProgress({
        totalPages,
        processedPages: pageNum - 1,
        currentPage: pageNum,
        percent: auditStartPercent,
        stage: 'auditing',
        statusText: `Auditing sheet ${pageNum} of ${totalPages} against ${activeScopeLabel}...`,
      });

      const sheetReport = await postAuditRequest(
        {
          fileName: file.name,
          pageCount: totalPages,
          sheetNumber: pageNum,
          totalPages,
          standard,
          isAssembly,
          isWelded,
          weldingStandard,
          ...(pageNum > 1 && sheet1Summary ? { sheet1Summary } : {}),
          ...(pageTextLayer.fullText ? { pageText: pageTextLayer.fullText } : {}),
          ...(pageNum === 1 && pageTextLayer.titleBlockText
            ? { titleBlockText: pageTextLayer.titleBlockText }
            : {}),
          ...(pagePdfBase64
            ? { pdfBase64: pagePdfBase64 }
            : { pageImages: renderedPage ? [renderedPage] : undefined }),
          reasoningDepth,
          ...(mockReplay ? { mockReplay: true } : {}),
        },
        signal,
        authToken,
        auditSessionToken,
      );

      throwIfAborted(signal);

      if (pageNum === 1 && sheetReport.drawingName.trim()) {
        resolvedDrawingName = sheetReport.drawingName.trim();
      }
      const sheetSummary = normalizeExecutiveSummary(
        sheetReport.executive_summary || sheetReport.generalAssessment || '',
      );
      if (sheetSummary) {
        sheetAssessments.push(sheetSummary);
      }
      modelUsed = sheetReport.modelUsed || modelUsed;
      ruleCount = sheetReport.ruleCount || ruleCount;
      rulebookVersion = sheetReport.rulebookVersion || rulebookVersion;

      sheetReport.findings.forEach((finding, idx) => {
        allFindings.push({
          ...finding,
          id: `finding-p${pageNum}-${finding.priority.toLowerCase()}-${idx + 1}`,
          pageNumber: pageNum,
        });
      });
      if (Array.isArray(sheetReport.definedDatums)) {
        for (const datum of sheetReport.definedDatums) {
          allDefinedDatums.push({
            ...datum,
            pageNumber: pageNum,
          });
        }
      }
      if (Array.isArray(sheetReport.featureControlFrames)) {
        for (const fcf of sheetReport.featureControlFrames) {
          allFeatureControlFrames.push({
            ...fcf,
            pageNumber: pageNum,
          });
        }
      }

      const completedPercent = Math.round((pageNum / totalPages) * sheetProgressCap);
      emitProgress({
        totalPages,
        processedPages: pageNum,
        currentPage: pageNum,
        percent: completedPercent,
        stage: pageNum < totalPages ? 'auditing' : 'finalizing',
        statusText:
          pageNum < totalPages
            ? `Completed sheet ${pageNum} of ${totalPages}`
            : totalPages > 1
              ? `Completed all ${totalPages} sheets; preparing reconciliation pass...`
              : `Finalizing ${totalPages}-sheet audit report...`,
      });
    }

    let finalFindings = allFindings.sort((a, b) => {
      const priorityDelta = PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority);
      if (priorityDelta !== 0) return priorityDelta;
      return a.pageNumber - b.pageNumber;
    });

    let executiveSummary =
      totalPages === 1 && sheetAssessments[0]
        ? sheetAssessments[0]
        : buildMultiPageAssessment(totalPages, finalFindings, sheetAssessments, rulebookVersion);

    let markdown = formatAuditReportToMarkdown(
      resolvedDrawingName,
      executiveSummary,
      finalFindings,
      { isWelded, weldingStandard },
    );

    if (totalPages > 1 && (finalFindings.length > 0 || allFeatureControlFrames.length > 0)) {
      throwIfAborted(signal);
      emitProgress({
        totalPages,
        processedPages: totalPages,
        currentPage: totalPages,
        percent: 96,
        stage: 'finalizing',
        statusText: `Reconciling findings across all ${totalPages} sheets to remove duplicates and contradictions...`,
      });

      const reconciled = await postReconcileFindingsRequest(
        {
          drawingName: resolvedDrawingName,
          fileName: file.name,
          totalPages,
          standard,
          isAssembly,
          isWelded,
          weldingStandard,
          ...(sheet1Summary ? { sheet1Summary } : {}),
          findings: finalFindings,
          ...(allDefinedDatums.length > 0 ? { definedDatums: allDefinedDatums } : {}),
          ...(allFeatureControlFrames.length > 0
            ? { featureControlFrames: allFeatureControlFrames }
            : {}),
          reasoningDepth,
          ...(mockReplay ? { mockReplay: true } : {}),
        },
        signal,
        authToken,
        auditSessionToken,
      );

      finalFindings = reconciled.findings;
      executiveSummary =
        reconciled.executive_summary ||
        buildMultiPageAssessment(totalPages, finalFindings, sheetAssessments, rulebookVersion);
      markdown =
        reconciled.markdown ||
        formatAuditReportToMarkdown(resolvedDrawingName, executiveSummary, finalFindings, {
          isWelded,
          weldingStandard,
        });
    }

    if (totalPages > 1) {
      emitProgress({
        totalPages,
        processedPages: totalPages,
        currentPage: totalPages,
        percent: 100,
        stage: 'finalizing',
        statusText: `Completed ${totalPages}-sheet audit report`,
      });
    }

    return {
      drawingName: resolvedDrawingName,
      executive_summary: executiveSummary,
      generalAssessment: executiveSummary,
      findings: finalFindings,
      markdown,
      analyzedAt: new Date().toISOString(),
      rulebookVersion,
      ruleCount,
      pageCount: totalPages,
      modelUsed,
      isAssembly,
      isWelded,
      weldingStandard,
    };
  } finally {
    await loadingTask.destroy();
  }
}
