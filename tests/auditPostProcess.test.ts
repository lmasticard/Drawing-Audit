import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { applyDocumentLevelFacts, extractSheetFacts, sizeFieldMismatch } from '../src/lib/sheetFacts.ts';
import {
  CitationIndex,
  applyFindingPolicy,
  citationKey,
  textLayerFindings,
  type PolicyFinding,
} from '../src/lib/findingPolicy.ts';
import { runBatchChecks } from '../src/lib/batchChecks.ts';
import { getExecutiveVerdict } from '../src/types/audit.ts';

const A0 = { widthPt: 3370.4, heightPt: 2383.94 };
const A2 = { widthPt: 1683.78, heightPt: 1190.56 };

// Token sequences copied from the PDF.js text layer of real Lightship drawings.
const LIGHTSHIP_TITLE_BLOCK = [
  'TOLERANCE STANDARD:', ' ', 'ASME Y14.5', ' ', 'ALL DIMENSIONS IN MM',
  'DRAWN:', ' ', 'SIZE:', ' ', 'A2',
  'CHECKED:', 'DECLARED WEIGHT:', ' ', '[*]', ' ', 'DO NOT SCALE',
  'COMPUTED WEIGHT:', ' ', '11138g', ' ', 'TITLE:', ' ', 'CANOPY 2.0 WINDOW,', 'DINETTE, LAMINATED', 'GLASS, #10-A',
  'QUALITY APPROVAL:', 'MATERIAL:', ' ', 'laminated glass', ' ', 'PART NUMBER:', ' ', '1172920',
  'DATE:', ' ', '3/17/2025', ' ', 'MAJOR REVISION:', ' ', 'B',
  'SCALE:', ' ', '1:1', ' ', 'SHEET:', ' ', '1',
  '1. THIS PRINT IS A CRITICAL TO FUNCTION DRAWING. ALL NOMINAL PART GEOMETRY IS DEFINED IN 3D MODEL OF SAME PART NUMBER UNLESS OTHERWISE SPECIFIED. DRAWING NOT TO BE REPRODUCED AND IS UNCONTROLLED WHEN PRINTED.',
];

function facts(items: string[], size = A0, pageNumber = 1) {
  return extractSheetFacts({ pageNumber, ...size, items });
}

function finding(overrides: Partial<PolicyFinding>): PolicyFinding {
  return {
    id: 'f1',
    priority: 'P1',
    pageNumber: 1,
    location: 'Sheet 1',
    description: 'desc',
    impact: 'impact',
    recommendedFix: 'fix',
    costImpact: false,
    category: 'GD&T Compliance',
    auditScope: 'gdt',
    ...overrides,
  };
}

const ASME_IDS = JSON.parse(
  fs.readFileSync(path.resolve('src/data/asme-y14.5-2018-audit-rulebook.json'), 'utf-8'),
).rules.map((r: { citation_id: string }) => r.citation_id);
const citations = new CitationIndex(ASME_IDS);

describe('extractSheetFacts', () => {
  it('reads the Lightship title block and notes', () => {
    const f = facts(LIGHTSHIP_TITLE_BLOCK);
    assert.equal(f.physicalSize, 'A0');
    assert.equal(f.sizeField, 'A2');
    assert.equal(f.partNumber, '1172920');
    assert.equal(f.revision, 'B');
    assert.equal(f.scale, '1:1');
    assert.equal(f.sheetNumber, 1);
    assert.equal(f.title, 'CANOPY 2.0 WINDOW, DINETTE, LAMINATED GLASS, #10-A');
    assert.equal(f.units, 'mm');
    assert.equal(f.toleranceStandard, 'ASME Y14.5');
    assert.match(f.modelAuthorityNote ?? '', /GEOMETRY IS DEFINED IN 3D MODEL/);
    assert.equal(sizeFieldMismatch(f), true);
  });

  it('reads "SHEET: 1 OF 1", "SHEET: 1/3" and a bare REVISION cell', () => {
    const a = facts(['SIZE:', 'A0', 'REVISION', 'A', 'SCALE:', '5:1', 'SHEET:', '1', 'OF', '1', 'TITLE:', 'SEE NOTES', '0.119kg', 'NUTPLATE ASSEMBLY', '[*]']);
    assert.equal(a.sheetNumber, 1);
    assert.equal(a.sheetCount, 1);
    assert.equal(a.revision, 'A');
    assert.equal(a.title?.startsWith('NUTPLATE ASSEMBLY'), true);
    const b = facts(['SHEET:', '1/3']);
    assert.deepEqual([b.sheetNumber, b.sheetCount], [1, 3]);
  });

  it('recognises the other model-authority wordings and the model number', () => {
    const variants: Array<[string, string | null]> = [
      ['UNMARKED DIMENSIONS TO BE TAKEN FROM SUPPLIED CAD MODEL OF SAME PART NUMBER.', null],
      ['4. DIMENSIONS REFERENCE 3D MODEL 1580806 FOR DIMENSIONS NOT SHOWN UNLESS OTHERWISE STATED', '1580806'],
      ['3. DIMENSIONS REFER TO 3D MODEL FOR DIMENSIONS NOT SHOWN UNLESS OTHERWISE STATED', null],
      ['2) ALL NOMINAL PART GEOMETRY IS DEFINED IN 3D MODEL 1468536 UNLESS OTHERWISE SPECIFIED', '1468536'],
    ];
    for (const [note, number] of variants) {
      const f = facts([note]);
      assert.ok(f.modelAuthorityNote, note);
      assert.equal(f.modelAuthorityPartNumber, number, note);
    }
    assert.equal(facts(['REMOVE ALL BURRS.']).modelAuthorityNote, null);
  });

  it('detects opposite-hand drawings', () => {
    const f = facts(['Symmetrically Opposite (Mirrored) from 9324628-CORNER EXTRUSION B, TUB']);
    assert.match(f.oppositeHandNote ?? '', /Symmetrically Opposite/);
  });

  it('copies sheet-1 notes to later sheets', () => {
    const [p1, p2] = applyDocumentLevelFacts([
      facts(LIGHTSHIP_TITLE_BLOCK, A2, 1),
      facts(['12 ±0.2', 'DETAIL B'], A2, 2),
    ]);
    assert.ok(p1.modelAuthorityNote);
    assert.equal(p2.modelAuthorityNote, p1.modelAuthorityNote);
    assert.equal(p2.unitsNote, p1.unitsNote);
    assert.equal(p2.sheetNumber, null);
  });
});

describe('applyFindingPolicy', () => {
  const sheet = facts(LIGHTSHIP_TITLE_BLOCK);

  it('normalises citation spellings', () => {
    assert.equal(citationKey('ASME Y14.5-2018 §4.1 (b)'), 'ASME-Y14.5-2018 4.1(B)');
    const { findings } = applyFindingPolicy([finding({ asmeCitation: 'ASME Y14.5-2018 4.1 (b)' })], sheet, citations);
    assert.equal(findings[0].asmeCitation, 'ASME-Y14.5-2018 4.1(b)');
    assert.equal(findings[0].citationStatus, 'valid');
  });

  it('marks citations that are not in the rulebook', () => {
    const { findings } = applyFindingPolicy([finding({ asmeCitation: 'ASME-Y14.5-2018 6.3.7' })], sheet, citations);
    assert.equal(findings[0].citationStatus, 'unknown');
    assert.equal(findings[0].asmeCitation, 'ASME-Y14.5-2018 6.3.7');
  });

  it('removes 4.2.3 unit-note findings when the units note is present, and keeps them listed', () => {
    const r = applyFindingPolicy([finding({ priority: 'P2', asmeCitation: 'ASME-Y14.5-2018 4.2.3' })], sheet, citations);
    assert.equal(r.findings.length, 0);
    assert.equal(r.suppressed.length, 1);
    assert.match(r.suppressed[0].reason, /ALL DIMENSIONS IN MM/);
  });

  it('keeps 4.2.3 findings when no units note was found', () => {
    const r = applyFindingPolicy([finding({ asmeCitation: 'ASME-Y14.5-2018 4.2.3' })], facts(['NOTES:']), citations);
    assert.equal(r.findings.length, 1);
  });

  it('caps 4.1(b) P0 at P1 when the 3D model governs, and says why', () => {
    const r = applyFindingPolicy([finding({ priority: 'P0', asmeCitation: 'ASME-Y14.5-2018 4.1(b)' })], sheet, citations);
    assert.equal(r.findings[0].priority, 'P1');
    assert.match(r.findings[0].policyNote ?? '', /^P0 → P1/);
  });

  it('leaves 4.1(b) P0 alone when there is no model note', () => {
    const r = applyFindingPolicy([finding({ priority: 'P0', asmeCitation: 'ASME-Y14.5-2018 4.1(b)' })], facts(['NOTES:']), citations);
    assert.equal(r.findings[0].priority, 'P0');
  });

  it('leaves P0s on other clauses alone', () => {
    const r = applyFindingPolicy([finding({ priority: 'P0', asmeCitation: 'ASME-Y14.5-2018 9.3' })], sheet, citations);
    assert.equal(r.findings[0].priority, 'P0');
  });
});

describe('textLayerFindings', () => {
  it('flags SIZE field vs sheet size, missing earlier sheets and a foreign model number', () => {
    const items = LIGHTSHIP_TITLE_BLOCK.map((t, i, all) => {
      if (t === '1' && all[i - 2] === 'SHEET:') return '2';
      if (t.startsWith('1. THIS PRINT')) return '2) ALL NOMINAL PART GEOMETRY IS DEFINED IN 3D MODEL 1468536 UNLESS OTHERWISE SPECIFIED';
      return t;
    });
    const ids = textLayerFindings({ facts: facts(items), totalPagesInFile: 1, includeDocumentLevel: true }).map((x) => x.id);
    assert.deepEqual(ids.sort(), ['text-p1-model-pn', 'text-p1-sheet-set', 'text-p1-size-field']);
  });

  it('raises nothing for a clean sheet 1', () => {
    const f = facts(LIGHTSHIP_TITLE_BLOCK.map((t) => (t === 'A2' ? 'A0' : t)));
    assert.deepEqual(textLayerFindings({ facts: f, totalPagesInFile: 1, includeDocumentLevel: true }), []);
  });
});

describe('getExecutiveVerdict', () => {
  it('passes drawings with only P2/P3 findings', () => {
    const v = getExecutiveVerdict([{ priority: 'P2' }, { priority: 'P3' }]);
    assert.equal(v.status, 'pass');
    assert.equal(v.label, 'PASS (2 P2/P3 findings)');
  });
  it('asks for revision when a P1 remains', () => {
    const v = getExecutiveVerdict([{ priority: 'P1' }, { priority: 'P3' }]);
    assert.equal(v.status, 'revise');
    assert.equal(v.severityTone, 'amber');
    assert.equal(v.label, 'REVISE (1 P1)');
  });
  it('is red when a P0 remains', () => {
    assert.equal(getExecutiveVerdict([{ priority: 'P0' }, { priority: 'P1' }]).severityTone, 'red');
  });
  it('passes a drawing with no findings', () => {
    assert.equal(getExecutiveVerdict([]).label, 'PASS (no findings)');
  });
});

describe('runBatchChecks', () => {
  const drawing = (fileName: string, items: string[], size = A2) => ({
    fileName,
    pageCount: 1,
    sheets: [facts(items, size)],
  });

  it('flags two different drawings with the same P/N and revision', () => {
    const block = (sizeField: string, scale: string) => ['SIZE:', sizeField, 'PART NUMBER:', '1248050', 'MAJOR REVISION:', 'A', 'SCALE:', scale, 'TITLE:', 'WINDOW GLASS PANEL FRAME, LARGE'];
    const issues = runBatchChecks([drawing('a.pdf', block('A2', '1:1')), drawing('b.pdf', block('A0', '1:2'), A0)]);
    const dup = issues.find((i) => i.kind === 'duplicate-part-revision');
    assert.equal(dup?.priority, 'P1');
    assert.deepEqual(dup?.files, ['a.pdf', 'b.pdf']);
  });

  it('flags one title used by two part numbers', () => {
    const issues = runBatchChecks([
      drawing('x.pdf', ['PART NUMBER:', '1856612', 'TITLE:', 'ASY, PRIVACY SHADE,', 'LOUNGE SIDE LH']),
      drawing('y.pdf', ['PART NUMBER:', '1974038', 'TITLE:', 'ASY, PRIVACY SHADE, LOUNGE SIDE LH']),
    ]);
    assert.ok(issues.some((i) => i.kind === 'same-title-different-part'));
  });
});

describe('unit-note findings that bundle other issues', () => {
  const sheet = facts(LIGHTSHIP_TITLE_BLOCK);
  it('keeps a bundled finding and explains why', () => {
    const r = applyFindingPolicy(
      [finding({ priority: 'P2', asmeCitation: 'ASME-Y14.5-2018 4.2.3', description: "The title block reads 'ALL DIMENSIONS IN MM'; CHECKED and QUALITY APPROVAL blocks are blank on a Rev A release." })],
      sheet,
      citations,
    );
    assert.equal(r.findings.length, 1);
    assert.equal(r.findings[0].priority, 'P2');
    assert.match(r.findings[0].policyNote ?? '', /meets 4.2.3/);
  });
  it('removes a unit-only finding even when it quotes the required wording', () => {
    const r = applyFindingPolicy(
      [finding({ priority: 'P2', asmeCitation: 'ASME-Y14.5-2018 4.2.3', description: "The Title Block states 'ALL DIMENSIONS IN MM' rather than 'UNLESS OTHERWISE SPECIFIED, ALL DIMENSIONS ARE IN MILLIMETERS'." })],
      sheet,
      citations,
    );
    assert.equal(r.findings.length, 0);
  });
});

describe('4.1(a) missing tolerances', () => {
  it('stays P0 on a model-governed drawing (the model gives no tolerances)', () => {
    const r = applyFindingPolicy([finding({ priority: 'P0', asmeCitation: 'ASME-Y14.5-2018 4.1(a)' })], facts(LIGHTSHIP_TITLE_BLOCK), citations);
    assert.equal(r.findings[0].priority, 'P0');
  });
  it('is capped at P1 on an opposite-hand drawing', () => {
    const r = applyFindingPolicy(
      [finding({ priority: 'P0', asmeCitation: 'ASME-Y14.5-2018 4.1(a)' })],
      facts(['All dimensions and tolerance controls are symmetrically opposite from 4423688 WINDOW 2.0']),
      citations,
    );
    assert.equal(r.findings[0].priority, 'P1');
  });
});
