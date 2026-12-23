/**
 * Cross-drawing checks over a batch, from title-block text only.
 *
 * Per-sheet audits cannot see other drawings, so they miss problems like two different
 * drawings released under the same part number and revision. These checks are
 * deterministic and reported once per batch.
 *
 * Pure module: no DOM, no Node APIs.
 */

import type { SheetFacts } from './sheetFacts.ts';

export interface BatchDrawing {
  /** Display name, usually the file name. */
  fileName: string;
  pageCount: number;
  /** Facts for every page, after applyDocumentLevelFacts. */
  sheets: SheetFacts[];
}

export interface BatchIssue {
  kind: 'duplicate-part-revision' | 'same-title-different-part' | 'incomplete-sheet-set';
  priority: 'P1' | 'P2';
  message: string;
  files: string[];
}

function normaliseTitle(title: string): string {
  return title.toUpperCase().replace(/[^A-Z0-9#]+/g, ' ').trim();
}

/** Content signature used to tell an identical re-upload from a genuinely different drawing. */
function signature(d: BatchDrawing): string {
  const first = d.sheets[0];
  return [d.pageCount, first?.physicalSize, first?.sizeField, first?.scale, first?.title].join('|');
}

export function runBatchChecks(drawings: BatchDrawing[]): BatchIssue[] {
  const issues: BatchIssue[] = [];
  const firstSheet = (d: BatchDrawing) => d.sheets[0];

  const byPartRev = new Map<string, BatchDrawing[]>();
  for (const d of drawings) {
    const s = firstSheet(d);
    if (!s?.partNumber) continue;
    const key = `${s.partNumber}|${s.revision ?? '?'}`;
    byPartRev.set(key, [...(byPartRev.get(key) ?? []), d]);
  }
  for (const [key, group] of byPartRev) {
    if (group.length < 2) continue;
    const [part, rev] = key.split('|');
    const distinct = new Set(group.map(signature)).size > 1;
    issues.push({
      kind: 'duplicate-part-revision',
      priority: distinct ? 'P1' : 'P2',
      message: distinct
        ? `${group.length} different drawings carry P/N ${part} Rev ${rev} (sheet size, scale or title differ). Only one can be the released Rev ${rev}.`
        : `P/N ${part} Rev ${rev} appears ${group.length} times in this batch (likely the same drawing uploaded twice).`,
      files: group.map((d) => d.fileName),
    });
  }

  const byTitle = new Map<string, BatchDrawing[]>();
  for (const d of drawings) {
    const s = firstSheet(d);
    if (!s?.title || !s.partNumber) continue;
    const key = normaliseTitle(s.title);
    if (key.length < 6) continue;
    byTitle.set(key, [...(byTitle.get(key) ?? []), d]);
  }
  for (const group of byTitle.values()) {
    const parts = new Set(group.map((d) => firstSheet(d)!.partNumber));
    if (parts.size < 2) continue;
    issues.push({
      kind: 'same-title-different-part',
      priority: 'P2',
      message: `Title "${firstSheet(group[0])!.title}" is used by ${parts.size} different part numbers (${[...parts].join(', ')}). Titles should tell parts apart.`,
      files: group.map((d) => d.fileName),
    });
  }

  for (const d of drawings) {
    for (const s of d.sheets) {
      if (s.sheetNumber !== null && s.sheetNumber > d.pageCount) {
        issues.push({
          kind: 'incomplete-sheet-set',
          priority: 'P1',
          message: `Title block reads SHEET ${s.sheetNumber} but the file has ${d.pageCount} page(s); earlier sheets are missing.`,
          files: [d.fileName],
        });
        break;
      }
    }
  }

  return issues;
}
