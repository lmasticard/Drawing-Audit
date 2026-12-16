/**
 * Deterministic post-pass over the model's findings.
 *
 * The model is good at spotting real problems but inconsistent at applying the rulebook's
 * own pass conditions and at picking severity. This pass fixes the cases that can be
 * decided from text-layer facts and the rulebook alone, and records every change it makes
 * so a reviewer can see why a finding moved or disappeared.
 *
 * Pure module: no DOM, no Node APIs.
 */

import type { SheetFacts } from './sheetFacts.ts';
import { sizeFieldMismatch } from './sheetFacts.ts';

export type PolicyPriority = 'P0' | 'P1' | 'P2' | 'P3';

export interface PolicyFinding {
  id: string;
  priority: PolicyPriority;
  pageNumber: number;
  location: string;
  description: string;
  impact: string;
  recommendedFix: string;
  asmeCitation?: string;
  costImpact: boolean;
  category: string;
  auditScope?: 'gdt' | 'welding';
  citationStatus?: 'valid' | 'unknown' | 'none';
  source?: 'model' | 'text-layer';
  /** Set when this pass changed the finding's priority, e.g. "P0 → P1: …". */
  policyNote?: string;
}

export interface SuppressedFinding<F extends PolicyFinding = PolicyFinding> {
  finding: F;
  reason: string;
}

export interface PolicyResult<F extends PolicyFinding = PolicyFinding> {
  findings: F[];
  suppressed: SuppressedFinding<F>[];
}

/**
 * Canonical form of a citation, so "ASME Y14.5-2018 §4.1(b)", "Y14.5-2018 4.1 (b)" and
 * "ASME-Y14.5-2018 4.1(b)" all compare equal.
 */
export function citationKey(citation: string): string {
  return citation
    .toUpperCase()
    .replace(/§/g, ' ')
    .replace(/\bASME[\s-]*Y14\.5M?[\s-]*2018\b/, 'ASME-Y14.5-2018')
    .replace(/^Y14\.5[\s-]*2018\b/, 'ASME-Y14.5-2018')
    .replace(/\bISO[\s-]*1101[\s:-]*2017\b/, 'ISO-1101-2017')
    .replace(/\bAWS[\s-]*A2\.4[\s:-]*2007\b/, 'AWS-A2.4-2007')
    .replace(/\bISO[\s-]*2553[\s:-]*2019\b/, 'ISO-2553-2019')
    .replace(/\s*\(\s*/g, '(')
    .replace(/\s*\)\s*/g, ')')
    .replace(/\s+/g, ' ')
    .trim();
}

export class CitationIndex {
  private readonly byKey = new Map<string, string>();

  constructor(citationIds: Iterable<string>) {
    for (const id of citationIds) {
      this.byKey.set(citationKey(id), id);
    }
  }

  /** The rulebook's own spelling of a citation, or null if it is not in any active rulebook. */
  resolve(citation: string | undefined): string | null {
    if (!citation || !citation.trim()) return null;
    return this.byKey.get(citationKey(citation)) ?? null;
  }
}

function citationIs(finding: PolicyFinding, ...clauses: string[]): boolean {
  if (!finding.asmeCitation) return false;
  const key = citationKey(finding.asmeCitation);
  return clauses.some((clause) => key === `ASME-Y14.5-2018 ${clause.toUpperCase()}`);
}

function downgrade<F extends PolicyFinding>(finding: F, to: PolicyPriority, reason: string): F {
  return {
    ...finding,
    priority: to,
    policyNote: `${finding.priority} → ${to}: ${reason}`,
  };
}

/**
 * Applies, in order:
 *  1. Citation validation against the active rulebooks (unknown IDs are kept but marked).
 *  2. ASME 4.2.3 unit-note findings are removed when the text layer shows a units note
 *     (the rulebook's pass condition is met), unless the finding also raises other issues.
 *  3. ASME 4.1(b) P0s are capped at P1 when a 3D-model authority note is present (the
 *     rulebook's 4.1(b) pass condition is met). On opposite-hand drawings, 4.1(a) and
 *     4.1(b) P0s are capped at P1 (the referenced drawing defines them).
 */
export function applyFindingPolicy<F extends PolicyFinding>(
  findings: F[],
  facts: SheetFacts | null,
  citations: CitationIndex,
): PolicyResult<F> {
  const kept: F[] = [];
  const suppressed: SuppressedFinding<F>[] = [];

  for (const original of findings) {
    let finding: F = { ...original, source: original.source ?? 'model' };

    const resolved = citations.resolve(finding.asmeCitation);
    if (!finding.asmeCitation || !finding.asmeCitation.trim()) {
      finding = { ...finding, asmeCitation: undefined, citationStatus: 'none' };
    } else if (resolved) {
      finding = { ...finding, asmeCitation: resolved, citationStatus: 'valid' };
    } else {
      finding = { ...finding, citationStatus: 'unknown' };
    }

    if (facts?.unitsNote && citationIs(finding, '4.2.3')) {
      if (!looksBundled(finding.description)) {
        suppressed.push({
          finding,
          reason: `Units note "${facts.unitsNote}" is on the drawing, which meets the 4.2.3 pass condition.`,
        });
        continue;
      }
      // The model packed other issues (blank approvals, dates, revisions…) into the unit-note
      // finding. Keep it so those are not lost, but say that the units part passes.
      finding = {
        ...finding,
        policyNote: `kept: the units note "${facts.unitsNote}" meets 4.2.3, but this finding also raises other issues.`,
      };
    }

    // A model-authority note covers missing dimensions (4.1(b)) but not missing tolerances
    // (4.1(a)): the model gives nominal geometry only. An opposite-hand note covers both,
    // because the referenced drawing carries the dimensions and the tolerances.
    if (finding.priority === 'P0') {
      if (facts?.oppositeHandNote && citationIs(finding, '4.1(a)', '4.1(b)')) {
        finding = downgrade(finding, 'P1', 'opposite-hand drawing; dimensions and tolerances are defined on the referenced drawing.');
      } else if (facts?.modelAuthorityNote && citationIs(finding, '4.1(b)')) {
        finding = downgrade(finding, 'P1', 'the drawing states that the 3D model defines undimensioned geometry (4.1(b) pass condition).');
      }
    }

    kept.push(finding);
  }

  return { findings: kept, suppressed };
}

/**
 * True when a finding's description raises more than one issue. Quoted drawing text is
 * ignored, so "'UNLESS OTHERWISE SPECIFIED, ALL DIMENSIONS ARE IN MILLIMETERS'" does not
 * count as a list.
 */
export function looksBundled(description: string): boolean {
  const unquoted = description
    .replace(/'[^']*'/g, "''")
    .replace(/"[^"]*"/g, '""')
    .replace(/[‘’][^‘’]*[‘’]/g, "''")
    .replace(/[“”][^“”]*[“”]/g, '""');
  return (
    /;|,\s+and\s/i.test(unquoted) ||
    /\b(?:CHECKED|DRAWN|APPROVAL|WEIGHT|DATE|REVISION|REV\b|FCF|POSITION|MMC|RFS|GAUGE|LBF|SUFFIX|DEGREE|NOTE\s+\d|\[\*\]|\[\+\]|PLACEHOLDER|BLANK|TOLERANCE BLOCK)/i.test(unquoted) ||
    /\[\*\]|\[\+\]/.test(description)
  );
}

export interface TextLayerFindingContext {
  facts: SheetFacts;
  totalPagesInFile: number;
  /** Emit document-level findings (model number vs part number) only once per file. */
  includeDocumentLevel: boolean;
}

/**
 * Findings that can be raised from the text layer alone, with fixed severity. These do not
 * depend on the model and come out the same on every run.
 */
export function textLayerFindings(ctx: TextLayerFindingContext): PolicyFinding[] {
  const { facts, totalPagesInFile } = ctx;
  const out: PolicyFinding[] = [];
  const base = {
    pageNumber: facts.pageNumber,
    costImpact: false,
    auditScope: 'gdt' as const,
    source: 'text-layer' as const,
    citationStatus: 'none' as const,
  };

  if (facts.sheetNumber !== null && facts.sheetNumber > totalPagesInFile) {
    out.push({
      ...base,
      id: `text-p${facts.pageNumber}-sheet-set`,
      priority: 'P1',
      location: 'Title Block, SHEET field',
      description: `Title block reads SHEET ${facts.sheetNumber}${facts.sheetCount ? ` OF ${facts.sheetCount}` : ''}, but the uploaded file has ${totalPagesInFile} page(s). The earlier sheet(s) of this drawing are not in the upload.`,
      impact: 'Notes, BOM, and views on the missing sheet(s) cannot be checked, and the shop may receive an incomplete drawing set.',
      recommendedFix: 'Audit and release the complete sheet set as one PDF.',
      category: 'Clarity & Title Block',
    });
  }

  if (sizeFieldMismatch(facts)) {
    out.push({
      ...base,
      id: `text-p${facts.pageNumber}-size-field`,
      priority: 'P2',
      location: 'Title Block, SIZE field',
      description: `Title block SIZE field reads "${facts.sizeField}" but the sheet is ${facts.physicalSize}.`,
      impact: 'Prints made at the stated size will be at the wrong scale, and the SCALE field becomes misleading.',
      recommendedFix: `Change the SIZE field to ${facts.physicalSize}, or move the drawing to a ${facts.sizeField} sheet.`,
      category: 'Clarity & Title Block',
    });
  }

  if (
    ctx.includeDocumentLevel &&
    facts.modelAuthorityPartNumber &&
    facts.partNumber &&
    !facts.partNumber.includes(facts.modelAuthorityPartNumber) &&
    !facts.modelAuthorityPartNumber.includes(facts.partNumber)
  ) {
    out.push({
      ...base,
      id: `text-p${facts.pageNumber}-model-pn`,
      priority: 'P1',
      location: 'General Notes, 3D model note',
      description: `The 3D model note names model ${facts.modelAuthorityPartNumber}, but the part number is ${facts.partNumber}.`,
      impact: 'Undimensioned geometry would be taken from a different part’s model.',
      recommendedFix: `Reference model ${facts.partNumber} (with its revision) in the note, or confirm that ${facts.modelAuthorityPartNumber} is intended.`,
      category: 'Clarity & Title Block',
    });
  }

  return out;
}
