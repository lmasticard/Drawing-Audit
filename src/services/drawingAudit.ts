import {
  AUDIT_STANDARDS,
  PRIORITY_ORDER,
  WELDING_STANDARDS,
  addAuditUsage,
  createEmptyAuditUsage,
  formatAuditReportToMarkdown,
  normalizeExecutiveSummary,
  type AuditFinding,
  type AuditProgress,
  type AuditReasoningDepth,
  type AuditStandard,
  type AuditUsageSummary,
  type DefinedDatumInfo,
  type DrawingAuditReport,
  type FeatureControlFrameInfo,
  type WeldingStandard,
} from '../types/audit';
import { DEFAULT_GEMINI_MODEL } from '../constants/model';
import { PDFDocument } from 'pdf-lib';
import { pdfjsLib } from '../utils/pdfHelpers';
import {
  compareSheetFingerprints,
  computeRevisionFindingsDiff,
  type SheetComparisonResult,
} from '../utils/revisionDiff';
import {
  applyDocumentLevelFacts,
  extractSheetFacts,
  type SheetFacts,
  type SheetTextInput,
} from '../lib/sheetFacts';
import type { SuppressedFinding } from '../lib/findingPolicy';

const DIRECT_PDF_MAX_BYTES = 14 * 1024 * 1024; // 14 MB direct PDF threshold (only single-page PDFs under 14 MB are sent as-is)
const MIN_RENDER_DPI = 300;
const MIN_LONG_EDGE_PX = 4000;
const MAX_CANVAS_EDGE_PX = 12000;
const MAX_CANVAS_AREA_PX = 64_000_000;
const MAX_RENDERED_IMAGE_BASE64_BYTES = 18 * 1024 * 1024; // Keep well under Gemini inline & 45 MB Express JSON limits

export const ACCESS_KEY_STORAGE_KEY = 'drawing_audit_access_key';

export function getStoredAccessKey(): string {
  try {
    return window.sessionStorage.getItem(ACCESS_KEY_STORAGE_KEY)?.trim() ?? '';
  } catch {
    return '';
  }
}

export function setStoredAccessKey(key: string): void {
  try {
    const trimmed = key.trim();
    if (trimmed) {
      window.sessionStorage.setItem(ACCESS_KEY_STORAGE_KEY, trimmed);
    } else {
      window.sessionStorage.removeItem(ACCESS_KEY_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export class AccessKeyRequiredError extends Error {
  readonly accessKeyRequired = true;

  constructor(message = 'Access key required') {
    super(message);
    this.name = 'AccessKeyRequiredError';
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
  sheetInput?: SheetTextInput;
  allSheetInputs?: SheetTextInput[];
  pdfBase64?: string;
  pageImages?: Array<{ pageNumber: number; mimeType: string; data: string }>;
  reasoningDepth: 'standard' | 'deep';
  mockReplay?: boolean;
}

interface Sheet1SummaryRequestPayload {
  fileName: string;
  totalPages: number;
  pageText?: string;
  cachedSummaryText?: string;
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
  suppressedFindings?: SuppressedFinding<AuditFinding>[];
  definedDatums?: DefinedDatumInfo[];
  featureControlFrames?: FeatureControlFrameInfo[];
  reasoningDepth: 'standard' | 'deep';
  mockReplay?: boolean;
}

interface ReconcileFindingsResponse {
  findings: AuditFinding[];
  suppressedFindings?: SuppressedFinding<AuditFinding>[];
  executive_summary: string;
  markdown: string;
  usage?: AuditUsageSummary;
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
  sheetInput: SheetTextInput;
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

    const rawItems: string[] = [];
    const positioned: PositionedText[] = [];
    for (const rawItem of textContent.items) {
      if (!('str' in rawItem) || typeof rawItem.str !== 'string') continue;
      rawItems.push(rawItem.str);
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

    const sheetInput: SheetTextInput = {
      pageNumber,
      widthPt: viewport.width,
      heightPt: viewport.height,
      items: rawItems,
    };

    if (positioned.length === 0) {
      return { fullText: '', titleBlockText: '', sheetInput };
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

    return { fullText, titleBlockText, sheetInput };
  } catch {
    return {
      fullText: '',
      titleBlockText: '',
      sheetInput: { pageNumber, widthPt: 0, heightPt: 0, items: [] },
    };
  }
}

async function hashBytesHex(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    try {
      const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      // Fall through to deterministic FNV-1a hash
    }
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    if ((i & 1) === 0) {
      h1 ^= bytes[i];
      h1 = Math.imul(h1, 0x01000193);
    } else {
      h2 ^= bytes[i];
      h2 = Math.imul(h2, 0x01000193);
    }
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

async function computeSingleSheetFingerprint(
  pdf: Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>,
  pageNumber: number,
  preExtractedText?: string,
): Promise<string> {
  const page = await pdf.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const longSide = Math.max(baseViewport.width, baseViewport.height, 1);
  const scale = Math.min(2, Math.max(0.25, 640 / longSide));
  const viewport = page.getViewport({ scale });
  const width = Math.max(1, Math.floor(viewport.width));
  const height = Math.max(1, Math.floor(viewport.height));

  const textLayer =
    preExtractedText !== undefined
      ? preExtractedText
      : (await extractPageTextLayer(pdf, pageNumber)).fullText;
  const textBytes = new TextEncoder().encode(
    `${Math.round(baseViewport.width)}x${Math.round(baseViewport.height)}|${textLayer}`,
  );
  const textHash = await hashBytesHex(textBytes);

  if (typeof document === 'undefined') {
    return `txt:${textHash}`;
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      return `txt:${textHash}`;
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    await page.render({ canvas, viewport }).promise;
    const pixels = ctx.getImageData(0, 0, width, height).data;
    const pixelHash = await hashBytesHex(
      new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength),
    );
    return `px:${pixelHash}|txt:${textHash}`;
  } catch {
    return `txt:${textHash}`;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function computePdfSheetFingerprints(
  pdf: Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>,
  signal?: AbortSignal,
): Promise<string[]> {
  const fingerprints: string[] = [];
  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum += 1) {
    throwIfAborted(signal);
    fingerprints.push(await computeSingleSheetFingerprint(pdf, pageNum));
  }
  return fingerprints;
}

async function computeFileSheetFingerprints(
  file: File,
  signal?: AbortSignal,
): Promise<string[]> {
  const buffer = await file.arrayBuffer();
  throwIfAborted(signal);
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;
  try {
    return await computePdfSheetFingerprints(pdf, signal);
  } finally {
    await loadingTask.destroy();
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

async function postAuditSessionRequest(
  payload: { fileName: string; totalPages: number; mockReplay?: boolean },
  signal?: AbortSignal,
): Promise<{ auditSessionToken?: string }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const accessKey = getStoredAccessKey();
  if (accessKey) {
    headers['X-Access-Key'] = accessKey;
  }

  const response = await fetch('/api/audit/session', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal,
  });

  const data = (await response.json().catch(() => ({}))) as {
    auditSessionToken?: string;
    error?: string;
    accessKeyRequired?: boolean;
  };

  if (response.status === 401 && data.accessKeyRequired) {
    throw new AccessKeyRequiredError(data.error || 'Access key required');
  }

  if (!response.ok) {
    throw new Error(
      data.error || `Failed to start audit session with status ${response.status}. Please try again.`,
    );
  }

  return {
    auditSessionToken:
      typeof data.auditSessionToken === 'string' && data.auditSessionToken.trim()
        ? data.auditSessionToken.trim()
        : undefined,
  };
}

async function postAuditRequest(
  payload: AuditRequestPayload,
  signal?: AbortSignal,
  auditSessionToken?: string | null,
): Promise<DrawingAuditReport> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const accessKey = getStoredAccessKey();
  if (accessKey) {
    headers['X-Access-Key'] = accessKey;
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
    accessKeyRequired?: boolean;
  };

  if (response.status === 401 && data.accessKeyRequired) {
    throw new AccessKeyRequiredError(data.error || 'Access key required');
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
): Promise<{ summaryText: string; auditSessionToken?: string; usage?: AuditUsageSummary }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const accessKey = getStoredAccessKey();
  if (accessKey) {
    headers['X-Access-Key'] = accessKey;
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
    usage?: AuditUsageSummary;
    error?: string;
    accessKeyRequired?: boolean;
  };

  if (response.status === 401 && data.accessKeyRequired) {
    throw new AccessKeyRequiredError(data.error || 'Access key required');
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
    usage: data.usage,
  };
}

async function postReconcileFindingsRequest(
  payload: ReconcileFindingsRequestPayload,
  signal?: AbortSignal,
  auditSessionToken?: string | null,
): Promise<ReconcileFindingsResponse> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const accessKey = getStoredAccessKey();
  if (accessKey) {
    headers['X-Access-Key'] = accessKey;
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
    accessKeyRequired?: boolean;
  };

  if (response.status === 401 && data.accessKeyRequired) {
    throw new AccessKeyRequiredError(data.error || 'Access key required');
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
    usage: data.usage,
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

export interface PreviousRevisionContext {
  file?: File;
  fileName: string;
  report: DrawingAuditReport;
}

export async function analyzeDrawingPdf(
  file: File,
  options?: {
    pageCount?: number;
    standard?: AuditStandard;
    isAssembly?: boolean;
    isWelded?: boolean;
    weldingStandard?: WeldingStandard | null;
    reasoningDepth?: AuditReasoningDepth;
    mockReplay?: boolean;
    previousRevision?: PreviousRevisionContext | null;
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
  const reasoningDepth: AuditReasoningDepth = options?.reasoningDepth ?? 'standard';
  const mockReplay = Boolean(import.meta.env.DEV && options?.mockReplay);
  const previousRevision = options?.previousRevision ?? null;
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

    emitProgress({
      totalPages,
      processedPages: 0,
      currentPage: 1,
      percent: 2,
      stage: 'preparing',
      statusText: previousRevision
        ? `Comparing ${totalPages} ${totalPages === 1 ? 'sheet' : 'sheets'} against previous revision...`
        : 'Indexing drawing sheets...',
    });

    const currentSheetFingerprints = await computePdfSheetFingerprints(pdf, signal);
    throwIfAborted(signal);

    let sheetComparison: SheetComparisonResult | null = null;
    if (previousRevision) {
      let prevFingerprints = previousRevision.report.sheetFingerprints;
      if (
        (!prevFingerprints || prevFingerprints.length !== previousRevision.report.pageCount) &&
        previousRevision.file
      ) {
        prevFingerprints = await computeFileSheetFingerprints(previousRevision.file, signal);
        throwIfAborted(signal);
      }
      if (prevFingerprints && prevFingerprints.length > 0) {
        sheetComparison = compareSheetFingerprints(prevFingerprints, currentSheetFingerprints);
      } else {
        sheetComparison = {
          changedSheets: Array.from({ length: totalPages }, (_, idx) => idx + 1),
          unchangedSheets: [],
          removedSheets: [],
        };
      }
    }

    const attachRevisionDiff = (report: DrawingAuditReport): DrawingAuditReport => {
      if (!previousRevision || !sheetComparison) {
        return {
          ...report,
          sheetFingerprints: currentSheetFingerprints,
        };
      }

      const diffResult = computeRevisionFindingsDiff({
        previousFileName: previousRevision.fileName,
        previousDrawingName: previousRevision.report.drawingName,
        previousAnalyzedAt: previousRevision.report.analyzedAt,
        previousPageCount: previousRevision.report.pageCount,
        currentPageCount: totalPages,
        sheetComparison,
        previousFindings: previousRevision.report.findings,
        currentFindings: report.findings,
      });

      const refreshedMarkdown = formatAuditReportToMarkdown(
        report.drawingName,
        report.executive_summary || report.generalAssessment,
        diffResult.findings,
        {
          isWelded: report.isWelded,
          weldingStandard: report.weldingStandard,
        },
      );

      return {
        ...report,
        findings: diffResult.findings,
        markdown: refreshedMarkdown,
        sheetFingerprints: currentSheetFingerprints,
        revisionDiff: diffResult.revisionDiff,
      };
    };

    // Fast path for revision re-audits when ZERO sheets changed (e.g., identical PDF or only trailing sheets removed)
    if (previousRevision && sheetComparison && sheetComparison.changedSheets.length === 0) {
      const retainedFindings = previousRevision.report.findings.filter(
        (f) => f.pageNumber <= totalPages,
      );
      const retainedDatums = previousRevision.report.definedDatums?.filter(
        (d) => d.pageNumber <= totalPages,
      );
      const retainedFcfs = previousRevision.report.featureControlFrames?.filter(
        (fcf) => fcf.pageNumber <= totalPages,
      );
      const drawingName = previousRevision.report.drawingName || file.name;
      const summary =
        sheetComparison.removedSheets.length > 0
          ? normalizeExecutiveSummary(
              `No remaining sheets changed compared to ${previousRevision.fileName} (${sheetComparison.removedSheets.length} ${sheetComparison.removedSheets.length === 1 ? 'sheet' : 'sheets'} removed). Carried forward ${retainedFindings.length} ${retainedFindings.length === 1 ? 'finding' : 'findings'} from unchanged sheets.`,
            )
          : normalizeExecutiveSummary(
              `All ${totalPages} ${totalPages === 1 ? 'sheet is' : 'sheets are'} unchanged compared to ${previousRevision.fileName}. Reused ${retainedFindings.length} prior audit ${retainedFindings.length === 1 ? 'finding' : 'findings'} without re-running model inference.`,
            );

      emitProgress({
        totalPages,
        processedPages: totalPages,
        currentPage: totalPages,
        percent: 100,
        stage: 'finalizing',
        statusText: 'No sheets changed — reused prior audit findings',
      });

      const retainedSheetFacts = previousRevision.report.sheetFacts?.filter(
        (s) => s.pageNumber <= totalPages,
      );
      const retainedSuppressed = previousRevision.report.suppressedFindings?.filter(
        (s) => s.finding.pageNumber <= totalPages,
      );

      return attachRevisionDiff({
        ...previousRevision.report,
        drawingName,
        executive_summary: summary,
        generalAssessment: summary,
        findings: retainedFindings,
        pageCount: totalPages,
        analyzedAt: new Date().toISOString(),
        definedDatums: retainedDatums,
        featureControlFrames: retainedFcfs,
        sheet1Summary: previousRevision.report.sheet1Summary,
        reasoningDepth: previousRevision.report.reasoningDepth ?? reasoningDepth,
        usage: createEmptyAuditUsage(),
        ...(retainedSheetFacts ? { sheetFacts: retainedSheetFacts } : {}),
        ...(retainedSuppressed ? { suppressedFindings: retainedSuppressed } : {}),
      });
    }

    // Unified single-page path: send the PDF as-is only when strictly under 14 MB;
    // otherwise rasterize page 1 at high DPI so both single-page cases share one upload flow.
    if (totalPages === 1) {
      const sendPdfDirectly = file.size < DIRECT_PDF_MAX_BYTES;

      emitProgress({
        totalPages: 1,
        processedPages: 0,
        currentPage: 1,
        percent: 12,
        stage: sendPdfDirectly ? 'preparing' : 'rendering',
        statusText: sendPdfDirectly
          ? 'Preparing sheet 1 of 1 and extracting PDF text layer...'
          : 'Rendering sheet 1 of 1 at high resolution and extracting PDF text layer...',
      });

      const page1TextLayer = await extractPageTextLayer(pdf, 1);
      throwIfAborted(signal);

      const singlePageAttachment = sendPdfDirectly
        ? { pdfBase64: bytesToBase64(rawBytes) }
        : { pageImages: [await renderLoadedPdfPageAsImage(pdf, 1)] };
      throwIfAborted(signal);

      const { auditSessionToken } = await postAuditSessionRequest(
        {
          fileName: file.name,
          totalPages: 1,
          ...(mockReplay ? { mockReplay: true } : {}),
        },
        signal,
      );
      throwIfAborted(signal);

      emitProgress({
        totalPages: 1,
        processedPages: 0,
        currentPage: 1,
        percent: 28,
        stage: 'auditing',
        statusText: previousRevision
          ? `Sheet 1 changed — re-auditing against ${activeScopeLabel}...`
          : `Auditing sheet 1 of 1 against ${activeScopeLabel}...`,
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
          sheetInput: page1TextLayer.sheetInput,
          ...singlePageAttachment,
          reasoningDepth,
          ...(mockReplay ? { mockReplay: true } : {}),
        },
        signal,
        auditSessionToken,
      );

      emitProgress({
        totalPages: 1,
        processedPages: 1,
        currentPage: 1,
        percent: 100,
        stage: 'finalizing',
        statusText: 'Completed sheet 1 of 1',
      });

      const normalizedSheetFacts = Array.isArray(report.sheetFacts)
        ? report.sheetFacts
        : report.sheetFacts
          ? [report.sheetFacts as unknown as SheetFacts]
          : [extractSheetFacts(page1TextLayer.sheetInput)];

      return attachRevisionDiff({
        ...report,
        sheetFacts: normalizedSheetFacts,
        suppressedFindings: report.suppressedFindings ?? [],
        reasoningDepth: report.reasoningDepth ?? reasoningDepth,
        usage: addAuditUsage(createEmptyAuditUsage(), report.usage),
      });
    }

    // Multi-page engineering drawing (totalPages > 1):
    // Process sheet-by-sheet with Sheet 1 context + cross-sheet reconciliation.
    // On revision re-audits, ONLY changed sheets are sent to the model; unchanged sheets reuse prior findings.
    const unchangedSet = new Set<number>(sheetComparison?.unchangedSheets ?? []);
    const changedSheetsList =
      sheetComparison?.changedSheets ??
      Array.from({ length: totalPages }, (_, idx) => idx + 1);
    const isPartialRevisionAudit = Boolean(previousRevision && unchangedSet.size > 0);

    const allFindings: AuditFinding[] = [];
    const allSuppressedFindings: SuppressedFinding<AuditFinding>[] = [];
    const sheetFactsByPage = new Map<number, SheetFacts>();
    const allDefinedDatums: DefinedDatumInfo[] = [];
    const allFeatureControlFrames: FeatureControlFrameInfo[] = [];
    const sheetAssessments: string[] = [];
    let resolvedDrawingName =
      isPartialRevisionAudit && unchangedSet.has(1) && previousRevision?.report.drawingName
        ? previousRevision.report.drawingName
        : file.name;
    let modelUsed: string = previousRevision?.report.modelUsed || DEFAULT_GEMINI_MODEL;
    let ruleCount =
      AUDIT_STANDARDS[standard].ruleCount +
      (weldingStandard ? WELDING_STANDARDS[weldingStandard].ruleCount : 0);
    let rulebookVersion: string = weldingStandard
      ? `${standard} + ${weldingStandard}`
      : standard;

    let sourcePdfDoc: PDFDocument | null = null;
    try {
      sourcePdfDoc = await PDFDocument.load(rawBytes, { ignoreEncryption: true });
    } catch {
      sourcePdfDoc = null;
    }

    throwIfAborted(signal);

    const pageTextLayers = new Map<number, ExtractedPageText>();
    for (let pageNum = 1; pageNum <= totalPages; pageNum += 1) {
      throwIfAborted(signal);
      pageTextLayers.set(pageNum, await extractPageTextLayer(pdf, pageNum));
    }
    const allSheetInputs: SheetTextInput[] = Array.from(
      { length: totalPages },
      (_, idx) => pageTextLayers.get(idx + 1)!.sheetInput,
    );

    const canReuseSheet1Summary = Boolean(
      isPartialRevisionAudit &&
        unchangedSet.has(1) &&
        previousRevision?.report.sheet1Summary?.trim(),
    );

    let sheet1TextLayer: ExtractedPageText | null = pageTextLayers.get(1) ?? null;
    let sheet1PdfBase64: string | null = null;
    let sheet1RenderedPage: { pageNumber: number; mimeType: string; data: string } | null = null;
    let sheet1Summary = '';
    let auditSessionToken: string | undefined;
    let aggregatedUsage = createEmptyAuditUsage();

    if (canReuseSheet1Summary && previousRevision?.report.sheet1Summary) {
      emitProgress({
        totalPages,
        processedPages: 0,
        currentPage: 1,
        percent: 4,
        stage: 'preparing',
        statusText: `Sheet 1 unchanged — reusing cached Sheet 1 context (${changedSheetsList.length} of ${totalPages} ${changedSheetsList.length === 1 ? 'sheet' : 'sheets'} changed)...`,
      });
      const cachedResult = await postSheet1SummaryRequest(
        {
          fileName: file.name,
          totalPages,
          cachedSummaryText: previousRevision.report.sheet1Summary,
          ...(mockReplay ? { mockReplay: true } : {}),
        },
        signal,
      );
      sheet1Summary = cachedResult.summaryText;
      auditSessionToken = cachedResult.auditSessionToken;
      aggregatedUsage = addAuditUsage(aggregatedUsage, cachedResult.usage);
    } else {
      emitProgress({
        totalPages,
        processedPages: 0,
        currentPage: 1,
        percent: 3,
        stage: 'preparing',
        statusText: isPartialRevisionAudit
          ? `Extracting updated Sheet 1 context (${changedSheetsList.length} of ${totalPages} sheets changed)...`
          : 'Extracting Sheet 1 summary (title block, datums, notes, tolerances)...',
      });

      sheet1TextLayer = sheet1TextLayer ?? (await extractPageTextLayer(pdf, 1));
      throwIfAborted(signal);

      sheet1PdfBase64 = sourcePdfDoc ? await extractSinglePdfPageBase64(sourcePdfDoc, 1) : null;
      throwIfAborted(signal);

      sheet1RenderedPage = sheet1PdfBase64 ? null : await renderLoadedPdfPageAsImage(pdf, 1);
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
      );
      sheet1Summary = sheet1SummaryResult.summaryText;
      auditSessionToken = sheet1SummaryResult.auditSessionToken;
      aggregatedUsage = addAuditUsage(aggregatedUsage, sheet1SummaryResult.usage);
    }
    throwIfAborted(signal);

    const sheetProgressCap = 94;

    for (let pageNum = 1; pageNum <= totalPages; pageNum += 1) {
      throwIfAborted(signal);

      if (isPartialRevisionAudit && unchangedSet.has(pageNum) && previousRevision) {
        const carriedFindings = previousRevision.report.findings.filter(
          (f) => f.pageNumber === pageNum,
        );
        carriedFindings.forEach((finding, idx) => {
          allFindings.push({
            ...finding,
            id: finding.id || `finding-p${pageNum}-${finding.priority.toLowerCase()}-${idx + 1}`,
            pageNumber: pageNum,
          });
        });
        if (Array.isArray(previousRevision.report.suppressedFindings)) {
          for (const suppressed of previousRevision.report.suppressedFindings) {
            if (suppressed.finding.pageNumber === pageNum) {
              allSuppressedFindings.push(suppressed);
            }
          }
        }
        const carriedSheetFacts = previousRevision.report.sheetFacts?.find(
          (s) => s.pageNumber === pageNum,
        );
        if (carriedSheetFacts) {
          sheetFactsByPage.set(pageNum, carriedSheetFacts);
        }
        if (Array.isArray(previousRevision.report.definedDatums)) {
          for (const datum of previousRevision.report.definedDatums) {
            if (datum.pageNumber === pageNum) {
              allDefinedDatums.push(datum);
            }
          }
        }
        if (Array.isArray(previousRevision.report.featureControlFrames)) {
          for (const fcf of previousRevision.report.featureControlFrames) {
            if (fcf.pageNumber === pageNum) {
              allFeatureControlFrames.push(fcf);
            }
          }
        }

        const skippedPercent = Math.round((pageNum / totalPages) * sheetProgressCap);
        emitProgress({
          totalPages,
          processedPages: pageNum,
          currentPage: pageNum,
          percent: Math.max(5, skippedPercent),
          stage: pageNum < totalPages ? 'auditing' : 'finalizing',
          statusText: `Sheet ${pageNum} of ${totalPages} unchanged — reused ${carriedFindings.length} prior ${carriedFindings.length === 1 ? 'finding' : 'findings'}`,
        });
        continue;
      }

      const renderPercent = Math.min(
        sheetProgressCap - 1,
        Math.max(5, Math.round(((pageNum - 1 + 0.08) / totalPages) * sheetProgressCap)),
      );
      emitProgress({
        totalPages,
        processedPages: pageNum - 1,
        currentPage: pageNum,
        percent: renderPercent,
        stage: 'rendering',
        statusText: isPartialRevisionAudit
          ? `Preparing changed sheet ${pageNum} of ${totalPages}...`
          : `Preparing sheet ${pageNum} of ${totalPages}...`,
      });

      const pageTextLayer =
        pageTextLayers.get(pageNum) ??
        (pageNum === 1 && sheet1TextLayer
          ? sheet1TextLayer
          : await extractPageTextLayer(pdf, pageNum));
      throwIfAborted(signal);

      const pagePdfBase64 =
        pageNum === 1 && sheet1PdfBase64 !== null
          ? sheet1PdfBase64
          : sourcePdfDoc
            ? await extractSinglePdfPageBase64(sourcePdfDoc, pageNum)
            : null;
      throwIfAborted(signal);

      const renderedPage =
        pageNum === 1 && sheet1RenderedPage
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
        statusText: isPartialRevisionAudit
          ? `Re-auditing changed sheet ${pageNum} of ${totalPages} against ${activeScopeLabel}...`
          : `Auditing sheet ${pageNum} of ${totalPages} against ${activeScopeLabel}...`,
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
          sheetInput: pageTextLayer.sheetInput,
          ...(pageNum === 1 ? { allSheetInputs } : {}),
          ...(pagePdfBase64
            ? { pdfBase64: pagePdfBase64 }
            : { pageImages: renderedPage ? [renderedPage] : undefined }),
          reasoningDepth,
          ...(mockReplay ? { mockReplay: true } : {}),
        },
        signal,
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
      aggregatedUsage = addAuditUsage(aggregatedUsage, sheetReport.usage);

      sheetReport.findings.forEach((finding, idx) => {
        const preserveId =
          finding.source === 'text-layer' ||
          (typeof finding.id === 'string' &&
            (finding.id.startsWith('text-') ||
              finding.id.startsWith('finding-p1-tb-') ||
              finding.id.includes('-undef-datum-') ||
              finding.id.includes('-drf-constraint-')));
        allFindings.push({
          ...finding,
          id: preserveId
            ? finding.id
            : `finding-p${pageNum}-${finding.priority.toLowerCase()}-${idx + 1}`,
          pageNumber: pageNum,
        });
      });
      if (Array.isArray(sheetReport.suppressedFindings)) {
        for (const suppressed of sheetReport.suppressedFindings) {
          allSuppressedFindings.push(suppressed);
        }
      }
      if (Array.isArray(sheetReport.sheetFacts)) {
        for (const sf of sheetReport.sheetFacts) {
          if (sf && typeof sf.pageNumber === 'number') {
            sheetFactsByPage.set(sf.pageNumber, sf);
          }
        }
      } else if (sheetReport.sheetFacts) {
        const sf = sheetReport.sheetFacts as unknown as SheetFacts;
        sheetFactsByPage.set(sf.pageNumber ?? pageNum, sf);
      }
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
            : `Completed ${isPartialRevisionAudit ? `${changedSheetsList.length} changed` : `all ${totalPages}`} sheets; preparing reconciliation pass...`,
      });
    }

    const finalSheetFacts = applyDocumentLevelFacts(
      Array.from({ length: totalPages }, (_, idx) => {
        const p = idx + 1;
        return sheetFactsByPage.get(p) ?? extractSheetFacts(allSheetInputs[idx]);
      }),
    );

    let finalFindings = allFindings.sort((a, b) => {
      const priorityDelta = PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority);
      if (priorityDelta !== 0) return priorityDelta;
      return a.pageNumber - b.pageNumber;
    });
    let finalSuppressedFindings = allSuppressedFindings;

    let executiveSummary = buildMultiPageAssessment(
      totalPages,
      finalFindings,
      sheetAssessments,
      rulebookVersion,
    );

    let markdown = formatAuditReportToMarkdown(
      resolvedDrawingName,
      executiveSummary,
      finalFindings,
      { isWelded, weldingStandard },
    );

    if (finalFindings.length > 0 || allFeatureControlFrames.length > 0) {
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
          ...(allSuppressedFindings.length > 0
            ? { suppressedFindings: allSuppressedFindings }
            : {}),
          ...(allDefinedDatums.length > 0 ? { definedDatums: allDefinedDatums } : {}),
          ...(allFeatureControlFrames.length > 0
            ? { featureControlFrames: allFeatureControlFrames }
            : {}),
          reasoningDepth,
          ...(mockReplay ? { mockReplay: true } : {}),
        },
        signal,
        auditSessionToken,
      );

      aggregatedUsage = addAuditUsage(aggregatedUsage, reconciled.usage);
      finalFindings = reconciled.findings;
      if (Array.isArray(reconciled.suppressedFindings)) {
        finalSuppressedFindings = reconciled.suppressedFindings;
      }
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

    emitProgress({
      totalPages,
      processedPages: totalPages,
      currentPage: totalPages,
      percent: 100,
      stage: 'finalizing',
      statusText: isPartialRevisionAudit
        ? `Completed revision audit (${changedSheetsList.length} of ${totalPages} sheets re-checked)`
        : `Completed ${totalPages}-sheet audit report`,
    });

    return attachRevisionDiff({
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
      definedDatums: allDefinedDatums,
      featureControlFrames: allFeatureControlFrames,
      sheet1Summary,
      sheetFacts: finalSheetFacts,
      suppressedFindings: finalSuppressedFindings,
      reasoningDepth,
      usage: aggregatedUsage,
    });
  } finally {
    await loadingTask.destroy();
  }
}
