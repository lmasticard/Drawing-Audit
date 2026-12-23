import type { SheetFacts } from '../lib/sheetFacts.ts';
import type { SuppressedFinding } from '../lib/findingPolicy.ts';

export type AuditPriority = 'P0' | 'P1' | 'P2' | 'P3';

export type AuditStandard = 'ASME Y14.5-2018' | 'ISO 1101:2017';

export const AUDIT_STANDARD_OPTIONS: AuditStandard[] = ['ASME Y14.5-2018', 'ISO 1101:2017'];

export const AUDIT_STANDARDS: Record<
  AuditStandard,
  {
    id: AuditStandard;
    label: string;
    rulebookFile: string;
    ruleCount: number;
  }
> = {
  'ASME Y14.5-2018': {
    id: 'ASME Y14.5-2018',
    label: 'ASME Y14.5-2018',
    rulebookFile: 'src/data/asme-y14.5-2018-audit-rulebook.json',
    ruleCount: 227,
  },
  'ISO 1101:2017': {
    id: 'ISO 1101:2017',
    label: 'ISO 1101:2017',
    rulebookFile: 'src/data/iso-1101-2017-audit-rulebook.json',
    ruleCount: 199,
  },
};

export type WeldingStandard = 'AWS A2.4:2007' | 'ISO 2553:2019';

export const WELDING_STANDARD_OPTIONS: WeldingStandard[] = ['AWS A2.4:2007', 'ISO 2553:2019'];

export const WELDING_STANDARDS: Record<
  WeldingStandard,
  {
    id: WeldingStandard;
    shortLabel: 'AWS' | 'ISO';
    label: string;
    rulebookFile: string;
    ruleCount: number;
  }
> = {
  'AWS A2.4:2007': {
    id: 'AWS A2.4:2007',
    shortLabel: 'AWS',
    label: 'AWS A2.4:2007',
    rulebookFile: 'src/data/aws-a2.4-2007-audit-rulebook.json',
    ruleCount: 246,
  },
  'ISO 2553:2019': {
    id: 'ISO 2553:2019',
    shortLabel: 'ISO',
    label: 'ISO 2553:2019',
    rulebookFile: 'src/data/iso-2553-2019-audit-rulebook.json',
    ruleCount: 74,
  },
};

export type AuditFindingScope = 'gdt' | 'welding';

export type AuditReasoningDepth = 'standard' | 'deep';

export type FindingReviewDecision = 'accepted' | 'rejected' | 'false_positive';

export const FINDING_REVIEW_DECISION_LABELS: Record<FindingReviewDecision, string> = {
  accepted: 'Accepted',
  rejected: 'Rejected',
  false_positive: 'False positive',
};

export interface FindingDecisionCounts {
  accepted: number;
  rejected: number;
  falsePositive: number;
  unreviewed: number;
}

export function getFindingDecisionCounts(
  findings: Pick<AuditFinding, 'reviewDecision'>[],
): FindingDecisionCounts {
  let accepted = 0;
  let rejected = 0;
  let falsePositive = 0;
  let unreviewed = 0;
  for (const finding of findings) {
    if (finding.reviewDecision === 'accepted') accepted += 1;
    else if (finding.reviewDecision === 'rejected') rejected += 1;
    else if (finding.reviewDecision === 'false_positive') falsePositive += 1;
    else unreviewed += 1;
  }
  return { accepted, rejected, falsePositive, unreviewed };
}

export interface AuditBoundingBox {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}

export interface AuditFinding {
  id: string;
  priority: AuditPriority;
  pageNumber: number;
  location: string;
  description: string;
  impact: string;
  recommendedFix: string;
  asmeCitation?: string;
  unverifiedCitation?: boolean;
  citationStatus?: 'valid' | 'unknown' | 'none';
  source?: 'model' | 'text-layer';
  policyNote?: string;
  costImpact: boolean;
  category: string;
  auditScope?: AuditFindingScope;
  boundingBox?: AuditBoundingBox;
  reviewDecision?: FindingReviewDecision;
}

export type DatumGeometryType =
  | 'plane'
  | 'cylinder_or_axis'
  | 'width_or_center_plane'
  | 'cone'
  | 'sphere'
  | 'point'
  | 'complex_surface'
  | 'unknown';

export interface DefinedDatumInfo {
  label: string;
  geometryType: DatumGeometryType;
  pageNumber: number;
  location?: string;
}

export type FcfCharacteristicType =
  | 'position'
  | 'profile_of_a_surface'
  | 'profile_of_a_line'
  | 'perpendicularity'
  | 'parallelism'
  | 'angularity'
  | 'flatness'
  | 'straightness'
  | 'circularity'
  | 'cylindricity'
  | 'circular_runout'
  | 'total_runout'
  | 'concentricity'
  | 'symmetry'
  | 'other';

export type FcfFeatureGeometry =
  | 'single_hole_or_pin'
  | 'hole_or_feature_pattern'
  | 'planar_surface'
  | 'cylindrical_surface'
  | 'slot_or_width'
  | 'contoured_or_3d_surface'
  | 'all_over_or_general'
  | 'coaxial_feature'
  | 'other';

export type FcfIntent =
  | 'location'
  | 'orientation_only'
  | 'form_only'
  | 'pattern_self_relationship'
  | 'lower_composite_segment';

export interface FeatureControlFrameInfo {
  characteristic: FcfCharacteristicType;
  pageNumber: number;
  location: string;
  datums: string[];
  featureGeometry: FcfFeatureGeometry;
  intent: FcfIntent;
  constraintStatus?: 'sufficient' | 'under_constrained' | 'not_applicable';
  missingConstraintDetail?: string;
  boundingBox?: AuditBoundingBox;
}

export type RevisionDiffStatus = 'new' | 'resolved' | 'unchanged';

export interface RevisionDiffSummary {
  previousFileName: string;
  previousDrawingName: string;
  previousAnalyzedAt: string;
  previousPageCount: number;
  currentPageCount: number;
  changedSheets: number[];
  unchangedSheets: number[];
  removedSheets: number[];
  newFindingIds: string[];
  unchangedFindingIds: string[];
  resolvedFindings: AuditFinding[];
}

export interface AuditUsageSummary {
  promptTokens: number;
  cachedTokens: number;
  thoughtsTokens: number;
  outputTokens: number;
  totalTokens: number;
  calls: number;
}

export function createEmptyAuditUsage(): AuditUsageSummary {
  return {
    promptTokens: 0,
    cachedTokens: 0,
    thoughtsTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    calls: 0,
  };
}

export function addAuditUsage(
  base: AuditUsageSummary,
  addition?: Partial<AuditUsageSummary> | null,
): AuditUsageSummary {
  if (!addition) return base;
  const toNonNegInt = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
  return {
    promptTokens: base.promptTokens + toNonNegInt(addition.promptTokens),
    cachedTokens: base.cachedTokens + toNonNegInt(addition.cachedTokens),
    thoughtsTokens: base.thoughtsTokens + toNonNegInt(addition.thoughtsTokens),
    outputTokens: base.outputTokens + toNonNegInt(addition.outputTokens),
    totalTokens: base.totalTokens + toNonNegInt(addition.totalTokens),
    calls: base.calls + toNonNegInt(addition.calls),
  };
}

export interface DrawingAuditReport {
  drawingName: string;
  executive_summary: string;
  generalAssessment: string;
  findings: AuditFinding[];
  markdown: string;
  analyzedAt: string;
  rulebookVersion: string;
  ruleCount: number;
  pageCount: number;
  modelUsed: string;
  isAssembly?: boolean;
  isWelded?: boolean;
  weldingStandard?: WeldingStandard | null;
  definedDatums?: DefinedDatumInfo[];
  featureControlFrames?: FeatureControlFrameInfo[];
  sheetFingerprints?: string[];
  sheet1Summary?: string;
  revisionDiff?: RevisionDiffSummary;
  reasoningDepth?: AuditReasoningDepth;
  usage?: AuditUsageSummary;
  sheetFacts?: SheetFacts[];
  suppressedFindings?: SuppressedFinding<AuditFinding>[];
}

export interface ExecutiveVerdict {
  status: 'revise' | 'pass';
  severityTone: 'red' | 'amber' | 'green';
  label: string;
  findingsCount: number;
}

export interface BenchmarkDrawingRecord {
  id: string;
  savedAt: string;
  fileName: string;
  drawingName: string;
  rulebookVersion: string;
  ruleCount: number;
  pageCount: number;
  modelUsed: string;
  analyzedAt: string;
  isAssembly?: boolean;
  isWelded?: boolean;
  weldingStandard?: WeldingStandard | null;
  verdict: ExecutiveVerdict;
  executive_summary: string;
  decisionCounts: FindingDecisionCounts;
  findings: AuditFinding[];
  reasoningDepth?: AuditReasoningDepth;
  usage?: AuditUsageSummary;
}

export function getExecutiveVerdict(
  findings: Pick<AuditFinding, 'priority' | 'reviewDecision'>[],
): ExecutiveVerdict {
  const count = findings.length;
  const activeFindings = findings.filter(
    (f) => f.reviewDecision !== 'rejected' && f.reviewDecision !== 'false_positive',
  );
  const dismissedCount = count - activeFindings.length;
  const countText = `${count} ${count === 1 ? 'finding' : 'findings'}`;
  const dismissedSuffix = dismissedCount > 0 ? `, ${dismissedCount} dismissed` : '';

  const hasCritical = activeFindings.some((f) => f.priority === 'P0');
  const hasMajor = activeFindings.some((f) => f.priority === 'P1');
  if (hasCritical || hasMajor) {
    return {
      status: 'revise',
      severityTone: hasCritical ? 'red' : 'amber',
      label: `REVISE (${countText}${dismissedSuffix})`,
      findingsCount: count,
    };
  }
  return {
    status: 'pass',
    severityTone: 'green',
    label:
      dismissedCount > 0
        ? `PASS (${countText}${dismissedSuffix})`
        : 'PASS (only p2 and p3 findings)',
    findingsCount: count,
  };
}

export function normalizeExecutiveSummary(text: string): string {
  return (text || '')
    .split(/\r?\n+/)
    .map((line) => line.trim().replace(/^([-*•+]|\d+[.)])\s+/, ''))
    .filter(Boolean)
    .join(' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export interface AuditProgress {
  totalPages: number;
  processedPages: number;
  currentPage: number;
  percent: number;
  stage: 'preparing' | 'rendering' | 'auditing' | 'finalizing';
  statusText: string;
}

export type AuditRunState =
  | { status: 'idle' }
  | {
      status: 'queued';
      fileName: string;
      standard: AuditStandard;
      isAssembly?: boolean;
      isWelded?: boolean;
      weldingStandard?: WeldingStandard | null;
      queuePosition: number;
      totalInBatch: number;
    }
  | {
      status: 'analyzing';
      fileName: string;
      standard: AuditStandard;
      isAssembly?: boolean;
      isWelded?: boolean;
      weldingStandard?: WeldingStandard | null;
      startedAt: number;
      progress: AuditProgress;
    }
  | { status: 'complete'; report: DrawingAuditReport }
  | { status: 'error'; message: string };

export const PRIORITY_META: Record<
  AuditPriority,
  {
    code: AuditPriority;
    shortLabel: string;
    headingLabel: string;
    definition: string;
  }
> = {
  P0: {
    code: 'P0',
    shortLabel: 'Critical',
    headingLabel: 'P0 (Critical / Blocker)',
    definition:
      'Fatal flaws. Safety risks, impossible geometry, un-manufacturable features, or missing critical dimensions that prevent fabrication.',
  },
  P1: {
    code: 'P1',
    shortLabel: 'Major',
    headingLabel: 'P1 (Major)',
    definition:
      'Functional risks. GD&T errors, standard non-compliance, wrong material callouts, or missing tolerances.',
  },
  P2: {
    code: 'P2',
    shortLabel: 'Minor',
    headingLabel: 'P2 (Minor / Clarity)',
    definition:
      'Confusing layouts, overlapping lines, poor dimension placement, or missing title block info.',
  },
  P3: {
    code: 'P3',
    shortLabel: 'Suggestion',
    headingLabel: 'P3 (Suggestion)',
    definition: 'Best practice improvements, drafting standards, or aesthetic cleanup.',
  },
};

export const PRIORITY_ORDER: AuditPriority[] = ['P0', 'P1', 'P2', 'P3'];

export function isWeldingFinding(finding: Pick<AuditFinding, 'auditScope' | 'asmeCitation' | 'category'>): boolean {
  if (finding.auditScope === 'welding') {
    return true;
  }
  if (finding.asmeCitation && /^(AWS-A2\.4|ISO-2553)/i.test(finding.asmeCitation.trim())) {
    return true;
  }
  if (finding.category?.trim().toLowerCase() === 'welding compliance') {
    return true;
  }
  return false;
}

export function formatFindingLine(finding: AuditFinding): string {
  const citationSuffix = finding.unverifiedCitation
    ? ' (unverified citation)'
    : finding.asmeCitation?.trim()
      ? ` (${finding.asmeCitation.trim()})`
      : '';
  const decisionPrefix = finding.reviewDecision
    ? `[${FINDING_REVIEW_DECISION_LABELS[finding.reviewDecision]}] `
    : '';
  const costPrefix = finding.costImpact ? '[High Cost Impact] ' : '';
  return `${decisionPrefix}**${finding.location}:** ${costPrefix}${finding.description}${citationSuffix} -> ${finding.impact} -> ${finding.recommendedFix}`;
}

function appendPrioritySections(lines: string[], items: AuditFinding[]): void {
  for (const priority of PRIORITY_ORDER) {
    const meta = PRIORITY_META[priority];
    const group = items.filter((item) => item.priority === priority);
    lines.push('', `### ${meta.headingLabel}`);
    if (group.length === 0) {
      lines.push('- None identified.');
    } else {
      for (const item of group) {
        lines.push(`- ${formatFindingLine(item)}`);
      }
    }
  }
}

export function formatAuditReportToMarkdown(
  drawingName: string,
  executiveSummary: string,
  findings: AuditFinding[],
  options?: {
    isWelded?: boolean;
    weldingStandard?: WeldingStandard | null;
  },
): string {
  const verdict = getExecutiveVerdict(findings);
  const cleanSummary = normalizeExecutiveSummary(executiveSummary);
  const decisionCounts = getFindingDecisionCounts(findings);
  const hasReviewDecisions =
    decisionCounts.accepted + decisionCounts.rejected + decisionCounts.falsePositive > 0;
  const weldingFindings = findings.filter((item) => isWeldingFinding(item));
  const includeWeldingSection =
    Boolean(options?.isWelded && options?.weldingStandard) || weldingFindings.length > 0;

  const lines: string[] = [
    `# Drawing: ${drawingName}`,
    '',
    `**Verdict:** ${verdict.label}`,
  ];

  if (hasReviewDecisions) {
    lines.push(
      '',
      `**Review Decisions:** Accepted: ${decisionCounts.accepted} | Rejected: ${decisionCounts.rejected} | False positive: ${decisionCounts.falsePositive} | Unreviewed: ${decisionCounts.unreviewed}`,
    );
  }

  lines.push('', `**Executive Assessment:** ${cleanSummary}`, '', '## Actionable Findings');

  if (!includeWeldingSection) {
    appendPrioritySections(lines, findings);
    return lines.join('\n');
  }

  const gdtFindings = findings.filter((item) => !isWeldingFinding(item));
  appendPrioritySections(lines, gdtFindings);

  lines.push('', '## Welding standard Audit');
  if (options?.weldingStandard) {
    lines.push('', `**Welding Standard:** ${options.weldingStandard}`);
  }
  appendPrioritySections(lines, weldingFindings);

  return lines.join('\n');
}
