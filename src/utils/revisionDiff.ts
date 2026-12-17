import type {
  AuditBoundingBox,
  AuditFinding,
  RevisionDiffSummary,
} from '../types/audit';

export interface SheetComparisonResult {
  changedSheets: number[];
  unchangedSheets: number[];
  removedSheets: number[];
}

/**
 * Compare per-sheet fingerprints between a previous drawing revision and a new revision.
 * Sheet numbers are 1-based.
 */
export function compareSheetFingerprints(
  previousFingerprints: string[],
  currentFingerprints: string[],
): SheetComparisonResult {
  const changedSheets: number[] = [];
  const unchangedSheets: number[] = [];
  const removedSheets: number[] = [];

  for (let i = 0; i < currentFingerprints.length; i += 1) {
    const pageNumber = i + 1;
    const prevHash = previousFingerprints[i];
    const currHash = currentFingerprints[i];
    if (prevHash && currHash && prevHash === currHash) {
      unchangedSheets.push(pageNumber);
    } else {
      changedSheets.push(pageNumber);
    }
  }

  for (let i = currentFingerprints.length; i < previousFingerprints.length; i += 1) {
    removedSheets.push(i + 1);
  }

  return { changedSheets, unchangedSheets, removedSheets };
}

const STOP_WORDS = new Set([
  'the',
  'a',
  'an',
  'of',
  'to',
  'in',
  'on',
  'at',
  'for',
  'is',
  'are',
  'be',
  'by',
  'with',
  'from',
  'that',
  'this',
  'it',
  'as',
  'or',
  'and',
  'not',
  'no',
  'has',
  'have',
  'should',
  'must',
]);

function normalizeText(value: string): string {
  return (value || '')
    .toLowerCase()
    .replace(/[^a-z0-9.+-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value: string): Set<string> {
  const normalized = normalizeText(value);
  const tokens = new Set<string>();
  if (!normalized) return tokens;
  for (const part of normalized.split(' ')) {
    if (part.length >= 2 && !STOP_WORDS.has(part)) {
      tokens.add(part);
    }
  }
  return tokens;
}

function diceSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let overlap = 0;
  for (const token of a) {
    if (b.has(token)) overlap += 1;
  }
  return (2 * overlap) / (a.size + b.size);
}

function boundingBoxIoU(a?: AuditBoundingBox, b?: AuditBoundingBox): number {
  if (!a || !b) return 0;
  const xOverlap = Math.max(0, Math.min(a.xmax, b.xmax) - Math.max(a.xmin, b.xmin));
  const yOverlap = Math.max(0, Math.min(a.ymax, b.ymax) - Math.max(a.ymin, b.ymin));
  const interArea = xOverlap * yOverlap;
  if (interArea <= 0) return 0;
  const areaA = Math.max(1, (a.xmax - a.xmin) * (a.ymax - a.ymin));
  const areaB = Math.max(1, (b.xmax - b.xmin) * (b.ymax - b.ymin));
  return interArea / (areaA + areaB - interArea);
}

function isExactMatch(prev: AuditFinding, curr: AuditFinding): boolean {
  if (prev.pageNumber !== curr.pageNumber) return false;
  return (
    normalizeText(prev.location) === normalizeText(curr.location) &&
    normalizeText(prev.description) === normalizeText(curr.description)
  );
}

function scoreFindingSimilarity(prev: AuditFinding, curr: AuditFinding): number {
  if (prev.pageNumber !== curr.pageNumber) return 0;

  const prevDesc = tokenize(`${prev.description} ${prev.recommendedFix}`);
  const currDesc = tokenize(`${curr.description} ${curr.recommendedFix}`);
  const descSim = diceSimilarity(prevDesc, currDesc);

  const prevLoc = tokenize(prev.location);
  const currLoc = tokenize(curr.location);
  const locSim = diceSimilarity(prevLoc, currLoc);

  const iou = boundingBoxIoU(prev.boundingBox, curr.boundingBox);

  const citationMatch =
    Boolean(prev.asmeCitation && curr.asmeCitation) &&
    normalizeText(prev.asmeCitation ?? '') === normalizeText(curr.asmeCitation ?? '');

  const categoryMatch =
    Boolean(prev.category && curr.category) &&
    normalizeText(prev.category) === normalizeText(curr.category);

  const meetsThreshold =
    descSim >= 0.45 ||
    (locSim >= 0.5 && descSim >= 0.25 && (categoryMatch || citationMatch)) ||
    (iou >= 0.25 && descSim >= 0.25);

  if (!meetsThreshold) return 0;

  return (
    descSim * 0.55 +
    locSim * 0.2 +
    iou * 0.15 +
    (citationMatch ? 0.06 : 0) +
    (categoryMatch ? 0.04 : 0)
  );
}

export interface ComputeRevisionDiffInput {
  previousFileName: string;
  previousDrawingName: string;
  previousAnalyzedAt: string;
  previousPageCount: number;
  currentPageCount: number;
  sheetComparison: SheetComparisonResult;
  previousFindings: AuditFinding[];
  currentFindings: AuditFinding[];
}

export interface ComputeRevisionDiffOutput {
  /**
   * Current findings with any prior reviewDecision preserved onto matched unchanged findings.
   */
  findings: AuditFinding[];
  revisionDiff: RevisionDiffSummary;
}

/**
 * Diff findings between a previous revision and the current revision into:
 * - new (newly introduced in the current revision)
 * - unchanged (still present in the current revision, including carried-forward unchanged sheets)
 * - resolved (present in the previous revision, no longer present in the current revision)
 */
export function computeRevisionFindingsDiff(
  input: ComputeRevisionDiffInput,
): ComputeRevisionDiffOutput {
  const {
    previousFileName,
    previousDrawingName,
    previousAnalyzedAt,
    previousPageCount,
    currentPageCount,
    sheetComparison,
    previousFindings,
    currentFindings,
  } = input;

  const matchedPrevIndices = new Set<number>();
  const matchedCurrToPrev = new Map<number, number>();

  // Pass 1: Exact normalized match (captures carried-forward findings from unchanged sheets & exact repeats)
  for (let cIdx = 0; cIdx < currentFindings.length; cIdx += 1) {
    const curr = currentFindings[cIdx];
    for (let pIdx = 0; pIdx < previousFindings.length; pIdx += 1) {
      if (matchedPrevIndices.has(pIdx)) continue;
      const prev = previousFindings[pIdx];
      if (isExactMatch(prev, curr)) {
        matchedPrevIndices.add(pIdx);
        matchedCurrToPrev.set(cIdx, pIdx);
        break;
      }
    }
  }

  // Pass 2: Greedy best-pair fuzzy engineering similarity match on remaining same-sheet findings
  const candidates: Array<{ cIdx: number; pIdx: number; score: number }> = [];
  for (let cIdx = 0; cIdx < currentFindings.length; cIdx += 1) {
    if (matchedCurrToPrev.has(cIdx)) continue;
    const curr = currentFindings[cIdx];
    for (let pIdx = 0; pIdx < previousFindings.length; pIdx += 1) {
      if (matchedPrevIndices.has(pIdx)) continue;
      const prev = previousFindings[pIdx];
      const score = scoreFindingSimilarity(prev, curr);
      if (score > 0) {
        candidates.push({ cIdx, pIdx, score });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  for (const cand of candidates) {
    if (matchedCurrToPrev.has(cand.cIdx) || matchedPrevIndices.has(cand.pIdx)) {
      continue;
    }
    matchedCurrToPrev.set(cand.cIdx, cand.pIdx);
    matchedPrevIndices.add(cand.pIdx);
  }

  const unchangedFindingIds: string[] = [];
  const newFindingIds: string[] = [];

  const mergedFindings: AuditFinding[] = currentFindings.map((curr, cIdx) => {
    const matchedPrevIdx = matchedCurrToPrev.get(cIdx);
    if (matchedPrevIdx !== undefined) {
      unchangedFindingIds.push(curr.id);
      const prev = previousFindings[matchedPrevIdx];
      if (!curr.reviewDecision && prev.reviewDecision) {
        return {
          ...curr,
          reviewDecision: prev.reviewDecision,
        };
      }
      return curr;
    }
    newFindingIds.push(curr.id);
    return curr;
  });

  const resolvedFindings: AuditFinding[] = previousFindings.filter(
    (_prev, pIdx) => !matchedPrevIndices.has(pIdx),
  );

  return {
    findings: mergedFindings,
    revisionDiff: {
      previousFileName,
      previousDrawingName,
      previousAnalyzedAt,
      previousPageCount,
      currentPageCount,
      changedSheets: [...sheetComparison.changedSheets],
      unchangedSheets: [...sheetComparison.unchangedSheets],
      removedSheets: [...sheetComparison.removedSheets],
      newFindingIds,
      unchangedFindingIds,
      resolvedFindings,
    },
  };
}
