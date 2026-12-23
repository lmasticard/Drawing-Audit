import {
  PRIORITY_ORDER,
  type AuditBoundingBox,
  type AuditFindingScope,
  type AuditPriority,
  type AuditStandard,
  type DatumGeometryType,
  type DefinedDatumInfo,
  type FcfCharacteristicType,
  type FcfFeatureGeometry,
  type FcfIntent,
  type FeatureControlFrameInfo,
  type WeldingStandard,
} from '../types/audit.ts';

export interface RawModelFinding {
  priority?: AuditPriority | string;
  pageNumber?: number;
  location?: string;
  description?: string;
  impact?: string;
  recommendedFix?: string;
  asmeCitation?: string;
  unverifiedCitation?: boolean;
  costImpact?: boolean;
  category?: string;
  auditScope?: AuditFindingScope | string;
  box_2d?: number[];
  boundingBox?: AuditBoundingBox;
}

export interface NormalizedModelFinding {
  id: string;
  priority: AuditPriority;
  pageNumber: number;
  location: string;
  description: string;
  impact: string;
  recommendedFix: string;
  asmeCitation?: string;
  unverifiedCitation?: boolean;
  costImpact: boolean;
  category: string;
  auditScope: AuditFindingScope;
  boundingBox?: AuditBoundingBox;
}

export interface RawFeatureControlFrame {
  characteristic?: FcfCharacteristicType | string;
  pageNumber?: number;
  location?: string;
  datums?: string[];
  featureGeometry?: FcfFeatureGeometry | string;
  intent?: FcfIntent | string;
  constraintStatus?: 'sufficient' | 'under_constrained' | 'not_applicable' | string;
  missingConstraintDetail?: string;
  box_2d?: number[];
  boundingBox?: AuditBoundingBox;
}

const VALID_DATUM_GEOMETRIES = new Set<DatumGeometryType>([
  'plane',
  'cylinder_or_axis',
  'width_or_center_plane',
  'cone',
  'sphere',
  'point',
  'complex_surface',
  'unknown',
]);

const VALID_FCF_CHARACTERISTICS = new Set<FcfCharacteristicType>([
  'position',
  'profile_of_a_surface',
  'profile_of_a_line',
  'perpendicularity',
  'parallelism',
  'angularity',
  'flatness',
  'straightness',
  'circularity',
  'cylindricity',
  'circular_runout',
  'total_runout',
  'concentricity',
  'symmetry',
  'other',
]);

const VALID_FCF_FEATURE_GEOMETRIES = new Set<FcfFeatureGeometry>([
  'single_hole_or_pin',
  'hole_or_feature_pattern',
  'planar_surface',
  'cylindrical_surface',
  'slot_or_width',
  'contoured_or_3d_surface',
  'all_over_or_general',
  'coaxial_feature',
  'other',
]);

const VALID_FCF_INTENTS = new Set<FcfIntent>([
  'location',
  'orientation_only',
  'form_only',
  'pattern_self_relationship',
  'lower_composite_segment',
]);

export function parseModelJsonResponse<T>(rawText: string): T {
  const trimmed = rawText.trim();
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const cleaned = trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    return JSON.parse(cleaned) as T;
  }
}

export function normalizeBoundingBox(raw: unknown): AuditBoundingBox | undefined {
  if (!Array.isArray(raw) || raw.length !== 4) {
    return undefined;
  }
  const nums = raw.map((v) => Number(v));
  if (nums.some((n) => !Number.isFinite(n))) {
    return undefined;
  }

  let [ymin, xmin, ymax, xmax] = nums.map((n) => Math.max(0, Math.min(1000, Math.round(n))));

  if (ymin > ymax) {
    [ymin, ymax] = [ymax, ymin];
  }
  if (xmin > xmax) {
    [xmin, xmax] = [xmax, xmin];
  }

  const width = xmax - xmin;
  const height = ymax - ymin;

  // Ignore degenerate zero-area boxes or full-sheet catch-all boxes (>96% of both axes)
  if (width < 2 || height < 2) {
    return undefined;
  }
  if (width > 960 && height > 960) {
    return undefined;
  }

  // Ensure very tiny callout points remain visibly selectable (min 14 units ~1.4%)
  if (width < 14) {
    const cx = Math.round((xmin + xmax) / 2);
    xmin = Math.max(0, cx - 7);
    xmax = Math.min(1000, cx + 7);
  }
  if (height < 14) {
    const cy = Math.round((ymin + ymax) / 2);
    ymin = Math.max(0, cy - 7);
    ymax = Math.min(1000, cy + 7);
  }

  return { ymin, xmin, ymax, xmax };
}

export function normalizeSingleParagraph(text: string): string {
  return text
    .split(/\r?\n+/)
    .map((line) => line.trim().replace(/^([-*•+]|\d+[.)])\s+/, ''))
    .filter(Boolean)
    .join(' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function normalizeRuleIdKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function buildValidRuleIdSet(
  rules: Array<{ rule_id?: string; citation_id?: string }>,
): Set<string> {
  const validIds = new Set<string>();
  for (const r of rules) {
    if (typeof r.rule_id === 'string' && r.rule_id.trim()) {
      validIds.add(normalizeRuleIdKey(r.rule_id));
    }
    if (typeof r.citation_id === 'string' && r.citation_id.trim()) {
      validIds.add(normalizeRuleIdKey(r.citation_id));
    }
  }
  return validIds;
}

export function isCitationInRulebookSets(
  citation: string,
  baseValidRuleIds: Set<string>,
  weldingValidRuleIds?: Set<string> | null,
): boolean {
  const hasId = (candidate: string): boolean => {
    const key = normalizeRuleIdKey(candidate);
    if (!key) return false;
    return baseValidRuleIds.has(key) || Boolean(weldingValidRuleIds?.has(key));
  };

  if (hasId(citation)) {
    return true;
  }

  const parts = citation
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length > 1) {
    return parts.every((part) => hasId(part));
  }

  return false;
}

export function normalizeDefinedDatumLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/^DATUM\s+/i, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/[ⓂⓁⓈⒻⓅⓉⓊ]/g, '')
    .trim();
  if (!cleaned) return null;
  // Datum target notation such as "A1", "A2", "A1-A3" establishes datum "A"
  const targetMatch = cleaned.match(/^([A-Z]{1,2})\d+(?:\s*[-–]\s*[A-Z]{1,2}\d+)?$/);
  if (targetMatch?.[1]) {
    return targetMatch[1];
  }
  const simpleMatch = cleaned.match(/^([A-Z]{1,2})$/);
  return simpleMatch?.[1] ?? null;
}

export function parseDatumLettersFromReference(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  const stripped = raw
    .trim()
    .toUpperCase()
    .replace(/^DATUM\s+/i, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/[ⓂⓁⓈⒻⓅⓉⓊ]/g, '')
    .replace(/\b(?:MMB|LMB|RMB|MMC|LMC|RFS|BSC|CF|CZ|SZ)\b/g, '')
    .trim();
  if (!stripped) return [];

  const letters: string[] = [];
  for (const part of stripped.split(/[-–/,\s]+/)) {
    const token = part.trim();
    if (!token) continue;
    const normalized = normalizeDefinedDatumLabel(token);
    if (normalized && !letters.includes(normalized)) {
      letters.push(normalized);
    }
  }
  return letters;
}

export function normalizeDefinedDatums(
  raw: unknown,
  defaultPage: number,
  totalPages: number,
): DefinedDatumInfo[] {
  if (!Array.isArray(raw)) return [];
  const normalized: DefinedDatumInfo[] = [];
  const seen = new Set<string>();

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<DefinedDatumInfo>;
    const rawLabel = typeof rec.label === 'string' ? rec.label : '';
    const labels = rawLabel.includes('-')
      ? parseDatumLettersFromReference(rawLabel)
      : (() => {
          const single = normalizeDefinedDatumLabel(rawLabel);
          return single ? [single] : [];
        })();
    if (labels.length === 0) continue;

    const geometryType: DatumGeometryType =
      typeof rec.geometryType === 'string' &&
      VALID_DATUM_GEOMETRIES.has(rec.geometryType as DatumGeometryType)
        ? (rec.geometryType as DatumGeometryType)
        : 'unknown';
    const pageNumber =
      typeof rec.pageNumber === 'number' && Number.isFinite(rec.pageNumber)
        ? Math.max(1, Math.min(totalPages, Math.floor(rec.pageNumber)))
        : defaultPage;
    const location =
      typeof rec.location === 'string' && rec.location.trim()
        ? rec.location.trim()
        : `Sheet ${pageNumber}`;

    for (const label of labels) {
      const key = `${label}::${pageNumber}::${geometryType}`;
      if (seen.has(key)) continue;
      seen.add(key);
      normalized.push({ label, geometryType, pageNumber, location });
    }
  }

  return normalized;
}

export function normalizeFeatureControlFrames(
  raw: unknown,
  defaultPage: number,
  totalPages: number,
): FeatureControlFrameInfo[] {
  if (!Array.isArray(raw)) return [];
  const normalized: FeatureControlFrameInfo[] = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<RawFeatureControlFrame>;
    const characteristic: FcfCharacteristicType =
      typeof rec.characteristic === 'string' &&
      VALID_FCF_CHARACTERISTICS.has(rec.characteristic as FcfCharacteristicType)
        ? (rec.characteristic as FcfCharacteristicType)
        : 'other';
    const pageNumber =
      typeof rec.pageNumber === 'number' && Number.isFinite(rec.pageNumber)
        ? Math.max(1, Math.min(totalPages, Math.floor(rec.pageNumber)))
        : defaultPage;
    const location =
      typeof rec.location === 'string' && rec.location.trim()
        ? rec.location.trim()
        : `Sheet ${pageNumber}`;
    const datums = Array.isArray(rec.datums)
      ? rec.datums
          .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
          .map((d) => d.trim())
      : [];
    const featureGeometry: FcfFeatureGeometry =
      typeof rec.featureGeometry === 'string' &&
      VALID_FCF_FEATURE_GEOMETRIES.has(rec.featureGeometry as FcfFeatureGeometry)
        ? (rec.featureGeometry as FcfFeatureGeometry)
        : 'other';
    const intent: FcfIntent =
      typeof rec.intent === 'string' && VALID_FCF_INTENTS.has(rec.intent as FcfIntent)
        ? (rec.intent as FcfIntent)
        : 'location';
    const constraintStatus =
      rec.constraintStatus === 'sufficient' ||
      rec.constraintStatus === 'under_constrained' ||
      rec.constraintStatus === 'not_applicable'
        ? rec.constraintStatus
        : undefined;
    const missingConstraintDetail =
      typeof rec.missingConstraintDetail === 'string' && rec.missingConstraintDetail.trim()
        ? rec.missingConstraintDetail.trim()
        : undefined;
    const boundingBox = rec.boundingBox ?? normalizeBoundingBox(rec.box_2d);

    normalized.push({
      characteristic,
      pageNumber,
      location,
      datums,
      featureGeometry,
      intent,
      ...(constraintStatus ? { constraintStatus } : {}),
      ...(missingConstraintDetail ? { missingConstraintDetail } : {}),
      ...(boundingBox ? { boundingBox } : {}),
    });
  }

  return normalized;
}

export interface NormalizeFindingsOptions {
  totalPages: number;
  sheetNumber?: number;
  baseStandard: AuditStandard;
  baseValidRuleIds: Set<string>;
  weldingStandard?: WeldingStandard | null;
  weldingValidRuleIds?: Set<string> | null;
}

export function normalizeModelFindings(
  rawFindings: unknown,
  options: NormalizeFindingsOptions,
): NormalizedModelFinding[] {
  if (!Array.isArray(rawFindings)) return [];

  const {
    totalPages,
    sheetNumber,
    baseStandard,
    baseValidRuleIds,
    weldingStandard = null,
    weldingValidRuleIds = null,
  } = options;

  return rawFindings
    .filter(
      (f): f is RawModelFinding =>
        Boolean(f) &&
        typeof f === 'object' &&
        typeof (f as RawModelFinding).description === 'string' &&
        (f as RawModelFinding).description!.trim().length > 0,
    )
    .map((f, idx) => {
      const priority: AuditPriority = PRIORITY_ORDER.includes(f.priority as AuditPriority)
        ? (f.priority as AuditPriority)
        : 'P2';
      const clampedPage = sheetNumber
        ? sheetNumber
        : typeof f.pageNumber === 'number' && Number.isFinite(f.pageNumber)
          ? Math.max(1, Math.min(totalPages, Math.floor(f.pageNumber)))
          : 1;
      const rawCitationStr =
        typeof f.asmeCitation === 'string' && f.asmeCitation.trim()
          ? f.asmeCitation.trim()
          : undefined;
      const isWeldingCitation = Boolean(
        rawCitationStr && /^(AWS-A2\.4|ISO-2553)/i.test(rawCitationStr),
      );
      const citationVerified = rawCitationStr
        ? isCitationInRulebookSets(rawCitationStr, baseValidRuleIds, weldingValidRuleIds)
        : false;
      const citationStr = citationVerified ? rawCitationStr : undefined;
      const unverifiedCitation = Boolean(rawCitationStr && !citationVerified);
      const categoryStr =
        typeof f.category === 'string' && f.category.trim()
          ? f.category.trim()
          : 'GD&T Compliance';
      const auditScope: AuditFindingScope =
        weldingStandard &&
        (f.auditScope === 'welding' ||
          isWeldingCitation ||
          categoryStr === 'Welding Compliance')
          ? 'welding'
          : 'gdt';

      return {
        id: `finding-p${clampedPage}-${priority.toLowerCase()}-${idx + 1}`,
        priority,
        pageNumber: clampedPage,
        location:
          typeof f.location === 'string' && f.location.trim()
            ? f.location.trim()
            : `Sheet ${clampedPage}`,
        description: f.description!.trim(),
        impact:
          typeof f.impact === 'string' && f.impact.trim()
            ? f.impact.trim()
            : 'May cause manufacturing ambiguity or inspection non-conformance.',
        recommendedFix:
          typeof f.recommendedFix === 'string' && f.recommendedFix.trim()
            ? f.recommendedFix.trim()
            : `Clarify the callout in accordance with ${
                auditScope === 'welding' && weldingStandard ? weldingStandard : baseStandard
              }.`,
        asmeCitation: citationStr,
        ...(unverifiedCitation ? { unverifiedCitation: true } : {}),
        costImpact: Boolean(f.costImpact),
        category: categoryStr,
        auditScope,
        boundingBox: f.boundingBox ?? normalizeBoundingBox(f.box_2d),
      };
    })
    .sort((a, b) => PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority));
}

export function isCodeGeneratedFindingId(id: string): boolean {
  return (
    id.startsWith('finding-p1-tb-') ||
    id.includes('-undef-datum-') ||
    id.includes('-drf-constraint-')
  );
}

export interface ReconcileGuardResult<T extends { id: string; source?: string }> {
  findings: T[];
  restoredIds: string[];
  inputCount: number;
  modelKeptCount: number;
  keptCount: number;
  keptFewerThanHalf: boolean;
  summaryNote: string | null;
}

export function applyReconcileGuard<T extends { id: string; source?: string }>(
  inputFindings: T[],
  modelKeptFindings: T[],
): ReconcileGuardResult<T> {
  const inputCount = inputFindings.length;
  const modelKeptCount = modelKeptFindings.length;
  const keptIds = new Set(modelKeptFindings.map((f) => f.id));
  const findings = [...modelKeptFindings];
  const restoredIds: string[] = [];

  for (const original of inputFindings) {
    if (!original?.id || keptIds.has(original.id)) continue;
    if (isCodeGeneratedFindingId(original.id) || original.source === 'text-layer') {
      keptIds.add(original.id);
      findings.push(original);
      restoredIds.push(original.id);
    }
  }

  const keptCount = findings.length;
  const keptFewerThanHalf = inputCount > 0 && modelKeptCount * 2 < inputCount;
  const summaryNote = keptFewerThanHalf
    ? `Reconciliation merged ${inputCount} findings into ${keptCount}.`
    : null;

  return {
    findings,
    restoredIds,
    inputCount,
    modelKeptCount,
    keptCount,
    keptFewerThanHalf,
    summaryNote,
  };
}

export function appendReconcileSummaryNote(summary: string, note: string | null): string {
  const trimmedSummary = summary.trim();
  if (!note) return trimmedSummary;
  if (!trimmedSummary) return note;
  const separator = /[.!?]$/.test(trimmedSummary) ? ' ' : '. ';
  return `${trimmedSummary}${separator}${note}`;
}
