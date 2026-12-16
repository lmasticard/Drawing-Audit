import type { SheetFacts } from '../lib/sheetFacts.ts';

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
    ruleCount: 191,
  },
  'ISO 1101:2017': {
    id: 'ISO 1101:2017',
    label: 'ISO 1101:2017',
    rulebookFile: 'src/data/iso-1101-2017-audit-rulebook.json',
    ruleCount: 163,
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
  costImpact: boolean;
  category: string;
  auditScope?: AuditFindingScope;
  boundingBox?: AuditBoundingBox;
  /** 'valid' = in the active rulebook, 'unknown' = cited ID not in any active rulebook. */
  citationStatus?: 'valid' | 'unknown' | 'none';
  /** 'text-layer' findings come from deterministic title block / notes checks, not the model. */
  source?: 'model' | 'text-layer';
  /** Why the post-pass changed this finding's priority, e.g. "P0 → P1: …". */
  policyNote?: string;
}

export interface SuppressedAuditFinding {
  finding: AuditFinding;
  reason: string;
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
  /** Findings removed because the drawing meets the cited rule's pass condition. */
  suppressedFindings?: SuppressedAuditFinding[];
  /** Title block / notes facts read from the PDF text layer, one per sheet. */
  sheetFacts?: SheetFacts[];
}

export interface ExecutiveVerdict {
  status: 'revise' | 'pass';
  severityTone: 'red' | 'amber' | 'green';
  label: string;
  findingsCount: number;
}

/**
 * REVISE only when a P0 or P1 finding remains. P2/P3 findings are clarity and
 * best-practice items that do not block release, so they PASS with a count.
 */
export function getExecutiveVerdict(findings: Pick<AuditFinding, 'priority'>[]): ExecutiveVerdict {
  const count = findings.length;
  const p0 = findings.filter((f) => f.priority === 'P0').length;
  const p1 = findings.filter((f) => f.priority === 'P1').length;

  if (p0 + p1 > 0) {
    const parts = [p0 > 0 ? `${p0} P0` : null, p1 > 0 ? `${p1} P1` : null].filter(Boolean);
    return {
      status: 'revise',
      severityTone: p0 > 0 ? 'red' : 'amber',
      label: `REVISE (${parts.join(', ')})`,
      findingsCount: count,
    };
  }
  return {
    status: 'pass',
    severityTone: 'green',
    label:
      count > 0
        ? `PASS (${count} P2/P3 ${count === 1 ? 'finding' : 'findings'})`
        : 'PASS (no findings)',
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
  const citationSuffix = finding.asmeCitation?.trim()
    ? ` (${finding.asmeCitation.trim()})`
    : '';
  const costPrefix = finding.costImpact ? '[High Cost Impact] ' : '';
  const sourcePrefix = finding.source === 'text-layer' ? '[Text-layer check] ' : '';
  const citationWarning = finding.citationStatus === 'unknown' ? ' [citation not in rulebook]' : '';
  const policySuffix = finding.policyNote ? ` _(Priority ${finding.policyNote})_` : '';
  return `**${finding.location}:** ${sourcePrefix}${costPrefix}${finding.description}${citationSuffix}${citationWarning} -> ${finding.impact} -> ${finding.recommendedFix}${policySuffix}`;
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

function appendSuppressedSection(lines: string[], suppressed: SuppressedAuditFinding[] | undefined): void {
  if (!suppressed || suppressed.length === 0) return;
  lines.push(
    '',
    '## Removed by rulebook pass conditions',
    '',
    'These model findings were removed because the drawing meets the cited rule\'s pass condition. They are listed so nothing disappears silently.',
  );
  for (const item of suppressed) {
    lines.push(`- ${formatFindingLine(item.finding)} — **Removed:** ${item.reason}`);
  }
}

export function formatAuditReportToMarkdown(
  drawingName: string,
  executiveSummary: string,
  findings: AuditFinding[],
  options?: {
    isWelded?: boolean;
    weldingStandard?: WeldingStandard | null;
    suppressedFindings?: SuppressedAuditFinding[];
  },
): string {
  const verdict = getExecutiveVerdict(findings);
  const cleanSummary = normalizeExecutiveSummary(executiveSummary);
  const weldingFindings = findings.filter((item) => isWeldingFinding(item));
  const includeWeldingSection =
    Boolean(options?.isWelded && options?.weldingStandard) || weldingFindings.length > 0;

  const lines: string[] = [
    `# Drawing: ${drawingName}`,
    '',
    `**Verdict:** ${verdict.label}`,
    '',
    `**Executive Assessment:** ${cleanSummary}`,
    '',
    '## Actionable Findings',
  ];

  if (!includeWeldingSection) {
    appendPrioritySections(lines, findings);
  } else {
    const gdtFindings = findings.filter((item) => !isWeldingFinding(item));
    appendPrioritySections(lines, gdtFindings);

    lines.push('', '## Welding standard Audit');
    if (options?.weldingStandard) {
      lines.push('', `**Welding Standard:** ${options.weldingStandard}`);
    }
    appendPrioritySections(lines, weldingFindings);
  }

  appendSuppressedSection(lines, options?.suppressedFindings);
  return lines.join('\n');
}
