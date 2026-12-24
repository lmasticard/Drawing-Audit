import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyDocumentLevelFacts,
  extractSheetFacts,
  formatSheetFactsForPrompt,
  physicalSheetSize,
  sizeFieldMismatch,
  type SheetTextInput,
} from '../src/lib/sheetFacts.ts';
import {
  applyFindingPolicy,
  citationKey,
  CitationIndex,
  looksBundled,
  textLayerFindings,
  type PolicyFinding,
} from '../src/lib/findingPolicy.ts';
import { runBatchChecks } from '../src/lib/batchChecks.ts';
import { applyReconcileGuard } from '../src/utils/auditResponseCleanup.ts';

function makePadTokens(count = 20): string[] {
  return Array.from({ length: count }, (_, idx) => `ITEM_${idx + 1}`);
}

function makeFinding(overrides: Partial<PolicyFinding> = {}): PolicyFinding {
  return {
    id: 'finding-p1-p0-1',
    priority: 'P0',
    pageNumber: 1,
    location: 'General Notes',
    description: 'Missing dimension.',
    impact: 'Part cannot be manufactured.',
    recommendedFix: 'Add the missing dimension.',
    asmeCitation: 'ASME-Y14.5-2018 4.1(b)',
    costImpact: false,
    category: 'Dimensions & Tolerances',
    auditScope: 'gdt',
    ...overrides,
  };
}

test('physicalSheetSize detects ISO A and ANSI sheet sizes within tolerance', () => {
  assert.equal(physicalSheetSize(3370, 2384), 'A0');
  assert.equal(physicalSheetSize(1684, 1191), 'A2');
  assert.equal(physicalSheetSize(1224, 792), 'ANSI B');
  assert.equal(physicalSheetSize(500, 500), null);
});

test('extractSheetFacts parses title block, units, standard, 3D model note, and sheet field', () => {
  const input: SheetTextInput = {
    pageNumber: 1,
    widthPt: 2384,
    heightPt: 1684,
    items: [
      ...makePadTokens(),
      'SIZE:',
      'A2',
      'SHEET:',
      '1',
      'OF',
      '3',
      'PART NUMBER:',
      '1340460',
      'TITLE:',
      'SEE NOTES',
      '1.2 kg',
      'UPPER MOUNTING BRACKET',
      'REVISION:',
      'B',
      'SCALE:',
      '1:2',
      '1. UNLESS OTHERWISE SPECIFIED, ALL DIMENSIONS ARE IN MM.',
      '2. INTERPRET DRAWING PER ASME Y14.5-2018.',
      '3. ALL NOMINAL PART GEOMETRY IS DEFINED IN 3D MODEL 1340460 OF SAME PART NUMBER.',
    ],
  };

  const facts = extractSheetFacts(input);
  assert.equal(facts.physicalSize, 'A1');
  assert.equal(facts.hasTextLayer, true);
  assert.equal(facts.sizeField, 'A2');
  assert.equal(sizeFieldMismatch(facts), true);
  assert.equal(facts.sheetNumber, 1);
  assert.equal(facts.sheetCount, 3);
  assert.equal(facts.partNumber, '1340460');
  assert.equal(facts.title, 'UPPER MOUNTING BRACKET');
  assert.equal(facts.revision, 'B');
  assert.equal(facts.scale, '1:2');
  assert.equal(facts.units, 'mm');
  assert.match(facts.unitsNote ?? '', /ALL DIMENSIONS ARE IN MM/i);
  assert.equal(facts.toleranceStandard, 'ASME Y14.5-2018');
  assert.equal(facts.modelAuthorityPartNumber, '1340460');
  assert.match(facts.modelAuthorityNote ?? '', /3D MODEL 1340460/i);
});

test('applyDocumentLevelFacts copies sheet 1 document-level notes to sheet 2 without overwriting sheet 2 fields', () => {
  const sheet1 = extractSheetFacts({
    pageNumber: 1,
    widthPt: 2384,
    heightPt: 1684,
    items: [
      ...makePadTokens(),
      'PART NUMBER:',
      '900100',
      'REVISION:',
      'A',
      'SHEET:',
      '1 OF 2',
      'ALL DIMENSIONS IN MM',
      'ALL NOMINAL PART GEOMETRY IS DEFINED IN 3D MODEL 900100.',
    ],
  });
  const sheet2 = extractSheetFacts({
    pageNumber: 2,
    widthPt: 2384,
    heightPt: 1684,
    items: [...makePadTokens(), 'SHEET:', '2 OF 2', 'SCALE:', '2:1'],
  });

  const merged = applyDocumentLevelFacts([sheet1, sheet2]);
  assert.equal(merged[1].partNumber, '900100');
  assert.equal(merged[1].revision, 'A');
  assert.equal(merged[1].units, 'mm');
  assert.equal(merged[1].modelAuthorityPartNumber, '900100');
  assert.equal(merged[1].sheetNumber, 2);
  assert.equal(merged[1].scale, '2:1');
});

test('formatSheetFactsForPrompt emits authoritative facts and rules when text layer exists', () => {
  const facts = extractSheetFacts({
    pageNumber: 1,
    widthPt: 1684,
    heightPt: 1191,
    items: [
      ...makePadTokens(),
      'SHEET:',
      '2',
      'ALL DIMENSIONS IN MM',
      'ALL NOMINAL PART GEOMETRY IS DEFINED IN 3D MODEL 1191150.',
    ],
  });

  const promptBlock = formatSheetFactsForPrompt(facts, 1);
  assert.match(promptBlock, /TEXT-LAYER FACTS \(read from the PDF text, authoritative\)/);
  assert.match(promptBlock, /PASSES ASME-Y14\.5-2018 4\.1\(b\)/);
  assert.match(promptBlock, /PASSES ASME-Y14\.5-2018 4\.2\.3/);
  assert.match(promptBlock, /incomplete sheet set/);

  const scannedFacts = extractSheetFacts({
    pageNumber: 1,
    widthPt: 1684,
    heightPt: 1191,
    items: ['ONLY', 'TWO'],
  });
  const scannedPrompt = formatSheetFactsForPrompt(scannedFacts, 1);
  assert.match(scannedPrompt, /no usable PDF text layer/i);
});

test('CitationIndex normalizes ASME, ISO, and AWS citation variants to rulebook spelling', () => {
  const index = new CitationIndex([
    'ASME-Y14.5-2018 4.1(b)',
    'ASME-Y14.5-2018 4.2.3',
    'ISO-1101-2017 8.2.2',
    'AWS-A2.4-2007 6.1',
  ]);

  assert.equal(citationKey('ASME Y14.5-2018 §4.1 (b)'), 'ASME-Y14.5-2018 4.1(B)');
  assert.equal(index.resolve('ASME Y14.5-2018 §4.1(b)'), 'ASME-Y14.5-2018 4.1(b)');
  assert.equal(index.resolve('Y14.5-2018 4.2.3'), 'ASME-Y14.5-2018 4.2.3');
  assert.equal(index.resolve('ISO 1101:2017 8.2.2'), 'ISO-1101-2017 8.2.2');
  assert.equal(index.resolve('AWS A2.4:2007 6.1'), 'AWS-A2.4-2007 6.1');
  assert.equal(index.resolve('ASME-Y14.5-2018 99.99'), null);
});

test('applyFindingPolicy suppresses unit-only 4.2.3 findings and keeps bundled 4.2.3 findings with policyNote', () => {
  const facts = extractSheetFacts({
    pageNumber: 1,
    widthPt: 1684,
    heightPt: 1191,
    items: [...makePadTokens(), 'UNLESS OTHERWISE SPECIFIED, ALL DIMENSIONS ARE IN MILLIMETERS'],
  });
  const citations = new CitationIndex(['ASME-Y14.5-2018 4.2.3']);

  const unitOnly = makeFinding({
    id: 'f-unit-only',
    priority: 'P1',
    asmeCitation: 'ASME Y14.5-2018 4.2.3',
    description:
      'Units note "UNLESS OTHERWISE SPECIFIED, ALL DIMENSIONS ARE IN MILLIMETERS" is missing.',
  });
  const bundled = makeFinding({
    id: 'f-bundled',
    priority: 'P1',
    asmeCitation: 'ASME-Y14.5-2018 4.2.3',
    description:
      'Units specification is unclear; also CHECKED and APPROVAL signature blocks are blank.',
  });

  assert.equal(looksBundled(unitOnly.description), false);
  assert.equal(looksBundled(bundled.description), true);

  const result = applyFindingPolicy([unitOnly, bundled], facts, citations);
  assert.equal(result.suppressed.length, 1);
  assert.equal(result.suppressed[0].finding.id, 'f-unit-only');
  assert.match(result.suppressed[0].reason, /4\.2\.3 pass condition/);

  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].id, 'f-bundled');
  assert.equal(result.findings[0].asmeCitation, 'ASME-Y14.5-2018 4.2.3');
  assert.equal(result.findings[0].citationStatus, 'valid');
  assert.match(result.findings[0].policyNote ?? '', /kept: the units note/i);
});

test('applyFindingPolicy downgrades 4.1(b) P0 to P1 when 3D model authority note is present, leaving 4.1(a) P0 unchanged', () => {
  const facts = extractSheetFacts({
    pageNumber: 1,
    widthPt: 1684,
    heightPt: 1191,
    items: [
      ...makePadTokens(),
      'ALL NOMINAL PART GEOMETRY IS DEFINED IN 3D MODEL 1340460 OF SAME PART NUMBER.',
    ],
  });
  const citations = new CitationIndex(['ASME-Y14.5-2018 4.1(a)', 'ASME-Y14.5-2018 4.1(b)']);

  const missingDim = makeFinding({
    id: 'f-dim',
    priority: 'P0',
    asmeCitation: 'ASME Y14.5-2018 §4.1(b)',
  });
  const missingTol = makeFinding({
    id: 'f-tol',
    priority: 'P0',
    asmeCitation: 'ASME-Y14.5-2018 4.1(a)',
    description: 'Dimension lacks a tolerance.',
  });

  const result = applyFindingPolicy([missingDim, missingTol], facts, citations);
  assert.equal(result.suppressed.length, 0);
  const dimOut = result.findings.find((f) => f.id === 'f-dim')!;
  const tolOut = result.findings.find((f) => f.id === 'f-tol')!;

  assert.equal(dimOut.priority, 'P1');
  assert.match(dimOut.policyNote ?? '', /^P0 → P1:.*3D model/);
  assert.equal(tolOut.priority, 'P0');
  assert.equal(tolOut.policyNote, undefined);
});

test('applyFindingPolicy downgrades both 4.1(a) and 4.1(b) P0s on opposite-hand drawings', () => {
  const facts = extractSheetFacts({
    pageNumber: 1,
    widthPt: 1684,
    heightPt: 1191,
    items: [...makePadTokens(), 'PART IS SYMMETRICALLY OPPOSITE FROM 100200-LH'],
  });
  const citations = new CitationIndex(['ASME-Y14.5-2018 4.1(a)', 'ASME-Y14.5-2018 4.1(b)']);

  const result = applyFindingPolicy(
    [
      makeFinding({ id: 'f-a', priority: 'P0', asmeCitation: 'ASME-Y14.5-2018 4.1(a)' }),
      makeFinding({ id: 'f-b', priority: 'P0', asmeCitation: 'ASME-Y14.5-2018 4.1(b)' }),
    ],
    facts,
    citations,
  );

  assert.equal(result.findings[0].priority, 'P1');
  assert.match(result.findings[0].policyNote ?? '', /opposite-hand drawing/i);
  assert.equal(result.findings[1].priority, 'P1');
  assert.match(result.findings[1].policyNote ?? '', /opposite-hand drawing/i);
});

test('textLayerFindings detects missing earlier sheet (1191150), size mismatch, and mismatched 3D model part number', () => {
  const facts1191150 = extractSheetFacts({
    pageNumber: 1,
    widthPt: 2384,
    heightPt: 1684,
    items: [
      ...makePadTokens(),
      'PART NUMBER:',
      '1191150',
      'SIZE:',
      'A2',
      'SHEET:',
      '2',
      'ALL NOMINAL PART GEOMETRY IS DEFINED IN 3D MODEL 1580806.',
    ],
  });

  const findings = textLayerFindings({
    facts: facts1191150,
    totalPagesInFile: 1,
    includeDocumentLevel: true,
  });

  assert.deepEqual(
    findings.map((f) => f.id),
    ['text-p1-sheet-set', 'text-p1-size-field', 'text-p1-model-pn'],
  );
  assert.equal(findings[0].priority, 'P1');
  assert.equal(findings[0].source, 'text-layer');
  assert.match(findings[0].description, /SHEET 2.*1 page\(s\)/);
  assert.equal(findings[1].priority, 'P2');
  assert.equal(findings[2].priority, 'P1');

  const sheet2Findings = textLayerFindings({
    facts: { ...facts1191150, pageNumber: 2 },
    totalPagesInFile: 2,
    includeDocumentLevel: false,
  });
  assert.deepEqual(
    sheet2Findings.map((f) => f.id),
    ['text-p2-size-field'],
  );
});

test('runBatchChecks reports incomplete sheet set (1191150), duplicate part+revision, and shared title', () => {
  const sheet1191150 = extractSheetFacts({
    pageNumber: 1,
    widthPt: 1684,
    heightPt: 1191,
    items: [
      ...makePadTokens(),
      'PART NUMBER:',
      '1191150',
      'REVISION:',
      'A',
      'TITLE:',
      'SUPPORT BRACKET',
      'SIZE:',
      'A2',
      'SCALE:',
      '1:1',
      'SHEET:',
      '2',
    ],
  });
  const sheetOtherSameTitle = extractSheetFacts({
    pageNumber: 1,
    widthPt: 1684,
    heightPt: 1191,
    items: [
      ...makePadTokens(),
      'PART NUMBER:',
      '1191151',
      'REVISION:',
      'A',
      'TITLE:',
      'SUPPORT BRACKET',
      'SIZE:',
      'A2',
      'SCALE:',
      '1:1',
      'SHEET:',
      '1',
    ],
  });
  const sheetConflictRev = extractSheetFacts({
    pageNumber: 1,
    widthPt: 2384,
    heightPt: 1684,
    items: [
      ...makePadTokens(),
      'PART NUMBER:',
      '1191151',
      'REVISION:',
      'A',
      'TITLE:',
      'DIFFERENT BRACKET',
      'SIZE:',
      'A1',
      'SCALE:',
      '1:2',
      'SHEET:',
      '1',
    ],
  });

  const issues = runBatchChecks([
    { fileName: '1191150.pdf', pageCount: 1, sheets: [sheet1191150] },
    { fileName: '1191151_a.pdf', pageCount: 1, sheets: [sheetOtherSameTitle] },
    { fileName: '1191151_b.pdf', pageCount: 1, sheets: [sheetConflictRev] },
  ]);

  const incomplete = issues.find((i) => i.kind === 'incomplete-sheet-set');
  assert.ok(incomplete);
  assert.equal(incomplete.priority, 'P1');
  assert.deepEqual(incomplete.files, ['1191150.pdf']);
  assert.match(incomplete.message, /SHEET 2/);

  const dup = issues.find((i) => i.kind === 'duplicate-part-revision');
  assert.ok(dup);
  assert.equal(dup.priority, 'P1');
  assert.deepEqual(dup.files, ['1191151_a.pdf', '1191151_b.pdf']);

  const sameTitle = issues.find((i) => i.kind === 'same-title-different-part');
  assert.ok(sameTitle);
  assert.equal(sameTitle.priority, 'P2');
  assert.deepEqual(sameTitle.files, ['1191150.pdf', '1191151_a.pdf']);
});

test('applyReconcileGuard preserves text-layer findings even if the model omits them', () => {
  const modelFinding = makeFinding({ id: 'finding-p1-p1-1', source: 'model' });
  const textFinding = makeFinding({
    id: 'text-p1-sheet-set',
    priority: 'P1',
    source: 'text-layer',
  });
  const tbFinding = makeFinding({
    id: 'finding-p1-tb-1',
    priority: 'P2',
    source: 'model',
  });

  const guard = applyReconcileGuard([modelFinding, textFinding, tbFinding], [modelFinding]);
  assert.deepEqual(
    guard.findings.map((f) => f.id),
    ['finding-p1-p1-1', 'text-p1-sheet-set', 'finding-p1-tb-1'],
  );
  assert.deepEqual(guard.restoredIds, ['text-p1-sheet-set', 'finding-p1-tb-1']);
});

test('sheet 2 inherits sheet 1 3D-model and units notes so 4.1(b) P0 lowers to P1 and unit-only 4.2.3 is removed', () => {
  const sheet1Facts = extractSheetFacts({
    pageNumber: 1,
    widthPt: 2384,
    heightPt: 1684,
    items: [
      ...makePadTokens(),
      'PART NUMBER:',
      '1340460',
      'SHEET:',
      '1 OF 2',
      'UNLESS OTHERWISE SPECIFIED, ALL DIMENSIONS ARE IN MM.',
      'ALL NOMINAL PART GEOMETRY IS DEFINED IN 3D MODEL 1340460 OF SAME PART NUMBER.',
    ],
  });
  const sheet2Facts = extractSheetFacts({
    pageNumber: 2,
    widthPt: 2384,
    heightPt: 1684,
    items: [...makePadTokens(), 'SHEET:', '2 OF 2', 'SECTION A-A', 'SCALE:', '1:1'],
  });

  const [, mergedSheet2] = applyDocumentLevelFacts([sheet1Facts, sheet2Facts]);
  const citations = new CitationIndex(['ASME-Y14.5-2018 4.1(b)', 'ASME-Y14.5-2018 4.2.3']);

  const sheet2Findings = [
    makeFinding({
      id: 'finding-p2-p0-1',
      priority: 'P0',
      pageNumber: 2,
      location: 'Sheet 2, Section A-A',
      asmeCitation: 'ASME-Y14.5-2018 4.1(b)',
      description: 'Rib height dimension is missing in Section A-A.',
    }),
    makeFinding({
      id: 'finding-p2-p1-1',
      priority: 'P1',
      pageNumber: 2,
      location: 'Sheet 2, General Notes',
      asmeCitation: 'ASME-Y14.5-2018 4.2.3',
      description: 'Units note is missing on sheet 2.',
    }),
  ];

  const result = applyFindingPolicy(sheet2Findings, mergedSheet2, citations);
  assert.equal(result.suppressed.length, 1);
  assert.equal(result.suppressed[0].finding.id, 'finding-p2-p1-1');
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].id, 'finding-p2-p0-1');
  assert.equal(result.findings[0].priority, 'P1');
  assert.match(result.findings[0].policyNote ?? '', /^P0 → P1:.*3D model/);
});

