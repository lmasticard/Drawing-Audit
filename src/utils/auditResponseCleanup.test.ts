import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  addAuditUsage,
  createEmptyAuditUsage,
  formatAuditReportToMarkdown,
  formatFindingLine,
  getExecutiveVerdict,
  getFindingDecisionCounts,
  type AuditFinding,
  type DrawingAuditReport,
} from '../types/audit';
import { createAuditReportPdfDocument } from './exportAuditPdf';
import {
  appendReconcileSummaryNote,
  applyReconcileGuard,
  buildValidRuleIdSet,
  isCitationInRulebookSets,
  isCodeGeneratedFindingId,
  normalizeBoundingBox,
  normalizeDefinedDatums,
  normalizeFeatureControlFrames,
  normalizeModelFindings,
  normalizeSingleParagraph,
  parseModelJsonResponse,
} from './auditResponseCleanup';
import {
  compareSheetFingerprints,
  computeRevisionFindingsDiff,
} from './revisionDiff';

describe('parseModelJsonResponse', () => {
  it('parses raw JSON directly', () => {
    const result = parseModelJsonResponse<{ drawingName: string }>('{"drawingName":"Bracket"}');
    assert.deepEqual(result, { drawingName: 'Bracket' });
  });

  it('strips ```json markdown fences and surrounding whitespace', () => {
    const fenced = '  ```json\n{"drawingName":"Housing","findings":[]}\n```  ';
    const result = parseModelJsonResponse<{ drawingName: string; findings: unknown[] }>(fenced);
    assert.deepEqual(result, { drawingName: 'Housing', findings: [] });
  });

  it('strips generic ``` fences without language tag', () => {
    const fenced = '```\n{"ok":true}\n```';
    assert.deepEqual(parseModelJsonResponse<{ ok: boolean }>(fenced), { ok: true });
  });

  it('throws SyntaxError on invalid JSON', () => {
    assert.throws(() => parseModelJsonResponse('not json at all'), SyntaxError);
  });
});

describe('normalizeBoundingBox', () => {
  it('accepts valid [ymin, xmin, ymax, xmax] coordinates', () => {
    assert.deepEqual(normalizeBoundingBox([100, 200, 300, 450]), {
      ymin: 100,
      xmin: 200,
      ymax: 300,
      xmax: 450,
    });
  });

  it('clamps out-of-range coordinates to [0, 1000] and rounds floats', () => {
    assert.deepEqual(normalizeBoundingBox([-20.4, 50.6, 1200.9, 500.2]), {
      ymin: 0,
      xmin: 51,
      ymax: 1000,
      xmax: 500,
    });
  });

  it('swaps inverted ymin/ymax and xmin/xmax coordinates', () => {
    assert.deepEqual(normalizeBoundingBox([400, 600, 120, 250]), {
      ymin: 120,
      xmin: 250,
      ymax: 400,
      xmax: 600,
    });
  });

  it('expands tiny selectable callout boxes (< 14 units) to at least 14 units', () => {
    const box = normalizeBoundingBox([500, 500, 504, 504]);
    assert.ok(box);
    assert.ok(box.xmax - box.xmin >= 14);
    assert.ok(box.ymax - box.ymin >= 14);
  });

  it('rejects degenerate boxes (< 2 units), full-sheet catch-all boxes, and malformed inputs', () => {
    assert.equal(normalizeBoundingBox([100, 200, 101, 250]), undefined);
    assert.equal(normalizeBoundingBox([5, 5, 995, 995]), undefined);
    assert.equal(normalizeBoundingBox([100, 200, 300]), undefined);
    assert.equal(normalizeBoundingBox(['100', 'bad', '300', '400']), undefined);
    assert.equal(normalizeBoundingBox(null), undefined);
  });
});

describe('normalizeSingleParagraph', () => {
  it('flattens multiline bullet and numbered lists into a single clean paragraph', () => {
    const raw = `
      - First issue on Sheet 1.
      * Second   issue with extra spaces.
      3) Third numbered line.
    `;
    assert.equal(
      normalizeSingleParagraph(raw),
      'First issue on Sheet 1. Second issue with extra spaces. Third numbered line.',
    );
  });

  it('returns empty string for whitespace-only input', () => {
    assert.equal(normalizeSingleParagraph('   \n\n  '), '');
  });
});

describe('citation verification', () => {
  const baseRules = buildValidRuleIdSet([
    { rule_id: 'ASME-Y14.5-2018-7.4', citation_id: 'ASME-Y14.5-2018 7.4' },
    { rule_id: 'ASME-Y14.36-2018-4.1', citation_id: 'ASME-Y14.36-2018 4.1' },
  ]);
  const weldingRules = buildValidRuleIdSet([
    { rule_id: 'AWS-A2.4-2007-5.3', citation_id: 'AWS-A2.4-2007 5.3' },
  ]);

  it('matches exact and case/whitespace-normalized rule IDs', () => {
    assert.equal(isCitationInRulebookSets('ASME-Y14.5-2018 7.4', baseRules, null), true);
    assert.equal(isCitationInRulebookSets('  asme-y14.5-2018   7.4 ', baseRules, null), true);
  });

  it('validates compound comma/semicolon citations only when every clause exists', () => {
    assert.equal(
      isCitationInRulebookSets('ASME-Y14.5-2018 7.4, ASME-Y14.36-2018 4.1', baseRules, null),
      true,
    );
    assert.equal(
      isCitationInRulebookSets('ASME-Y14.5-2018 7.4; ASME-Y14.5-2018 99.9', baseRules, null),
      false,
    );
  });

  it('accepts welding rulebook citations when welding set is active and rejects when absent', () => {
    assert.equal(isCitationInRulebookSets('AWS-A2.4-2007 5.3', baseRules, weldingRules), true);
    assert.equal(isCitationInRulebookSets('AWS-A2.4-2007 5.3', baseRules, null), false);
  });
});

describe('normalizeModelFindings', () => {
  const baseValidRuleIds = buildValidRuleIdSet([
    { rule_id: 'ASME-Y14.5-2018-7.4', citation_id: 'ASME-Y14.5-2018 7.4' },
  ]);
  const weldingValidRuleIds = buildValidRuleIdSet([
    { rule_id: 'AWS-A2.4-2007-5.3', citation_id: 'AWS-A2.4-2007 5.3' },
  ]);

  it('drops blank descriptions, defaults invalid priority to P2, clamps page, and sorts P0->P3', () => {
    const cleaned = normalizeModelFindings(
      [
        { description: '   ' },
        {
          priority: 'INVALID',
          pageNumber: 99,
          location: '',
          description: 'Minor note clarity issue.',
          impact: '',
          recommendedFix: '',
        },
        {
          priority: 'P0',
          pageNumber: -2,
          location: 'Front View, Zone B2',
          description: 'Undefined datum D in position callout.',
          impact: 'Cannot inspect.',
          recommendedFix: 'Define datum D.',
          asmeCitation: 'ASME-Y14.5-2018 7.4',
          costImpact: true,
          box_2d: [200, 300, 260, 420],
        },
      ],
      {
        totalPages: 3,
        baseStandard: 'ASME Y14.5-2018',
        baseValidRuleIds,
      },
    );

    assert.equal(cleaned.length, 2);
    assert.equal(cleaned[0].priority, 'P0');
    assert.equal(cleaned[0].pageNumber, 1);
    assert.equal(cleaned[0].asmeCitation, 'ASME-Y14.5-2018 7.4');
    assert.equal(cleaned[0].unverifiedCitation, undefined);
    assert.deepEqual(cleaned[0].boundingBox, { ymin: 200, xmin: 300, ymax: 260, xmax: 420 });

    assert.equal(cleaned[1].priority, 'P2');
    assert.equal(cleaned[1].pageNumber, 3);
    assert.equal(cleaned[1].location, 'Sheet 3');
    assert.match(cleaned[1].recommendedFix, /ASME Y14\.5-2018/);
  });

  it('strips fabricated citations and marks them unverifiedCitation=true', () => {
    const cleaned = normalizeModelFindings(
      [
        {
          priority: 'P1',
          pageNumber: 1,
          location: 'Section A-A',
          description: 'Hallucinated clause check.',
          impact: 'Misleading standard reference.',
          recommendedFix: 'Verify clause.',
          asmeCitation: 'ASME-Y14.5-2018 99.99',
        },
      ],
      {
        totalPages: 1,
        baseStandard: 'ASME Y14.5-2018',
        baseValidRuleIds,
      },
    );

    assert.equal(cleaned[0].asmeCitation, undefined);
    assert.equal(cleaned[0].unverifiedCitation, true);
  });

  it('tags welding findings only when a welding standard is active and respects sheetNumber override', () => {
    const raw = [
      {
        priority: 'P1',
        pageNumber: 1,
        location: 'Detail B',
        description: 'Fillet weld leg size omitted.',
        impact: 'Weld strength undefined.',
        recommendedFix: 'Add 6 mm leg size.',
        asmeCitation: 'AWS-A2.4-2007 5.3',
        category: 'Welding Compliance',
        auditScope: 'welding',
      },
    ];

    const withWelding = normalizeModelFindings(raw, {
      totalPages: 4,
      sheetNumber: 2,
      baseStandard: 'ASME Y14.5-2018',
      baseValidRuleIds,
      weldingStandard: 'AWS A2.4:2007',
      weldingValidRuleIds,
    });
    assert.equal(withWelding[0].pageNumber, 2);
    assert.equal(withWelding[0].auditScope, 'welding');
    assert.equal(withWelding[0].asmeCitation, 'AWS-A2.4-2007 5.3');

    const withoutWelding = normalizeModelFindings(raw, {
      totalPages: 4,
      sheetNumber: 2,
      baseStandard: 'ASME Y14.5-2018',
      baseValidRuleIds,
    });
    assert.equal(withoutWelding[0].auditScope, 'gdt');
    assert.equal(withoutWelding[0].unverifiedCitation, true);
  });
});

describe('normalizeDefinedDatums and normalizeFeatureControlFrames', () => {
  it('normalizes datum targets, splits common datums, and deduplicates entries', () => {
    const datums = normalizeDefinedDatums(
      [
        { label: 'Datum A1', geometryType: 'plane', pageNumber: 1, location: 'Front View' },
        { label: 'A2', geometryType: 'plane', pageNumber: 1, location: 'Front View' },
        { label: 'B-C', geometryType: 'cylinder_or_axis', pageNumber: 5, location: 'Section A-A' },
        { label: 'invalid1234', geometryType: 'bogus', pageNumber: 1 },
      ],
      1,
      2,
    );

    assert.deepEqual(datums, [
      { label: 'A', geometryType: 'plane', pageNumber: 1, location: 'Front View' },
      { label: 'B', geometryType: 'cylinder_or_axis', pageNumber: 2, location: 'Section A-A' },
      { label: 'C', geometryType: 'cylinder_or_axis', pageNumber: 2, location: 'Section A-A' },
    ]);
  });

  it('normalizes feature control frames with safe enum fallbacks and bounding boxes', () => {
    const fcfs = normalizeFeatureControlFrames(
      [
        {
          characteristic: 'position',
          pageNumber: 2,
          location: 'Top View',
          datums: [' A ', '', 'B'],
          featureGeometry: 'hole_or_feature_pattern',
          intent: 'location',
          constraintStatus: 'under_constrained',
          missingConstraintDetail: 'Missing tertiary datum',
          box_2d: [100, 150, 180, 300],
        },
        {
          characteristic: 'unknown_symbol',
          datums: [],
          featureGeometry: 'made_up',
          intent: 'made_up',
        },
      ],
      1,
      3,
    );

    assert.equal(fcfs.length, 2);
    assert.deepEqual(fcfs[0].datums, ['A', 'B']);
    assert.deepEqual(fcfs[0].boundingBox, { ymin: 100, xmin: 150, ymax: 180, xmax: 300 });
    assert.equal(fcfs[1].characteristic, 'other');
    assert.equal(fcfs[1].featureGeometry, 'other');
    assert.equal(fcfs[1].intent, 'location');
    assert.equal(fcfs[1].pageNumber, 1);
  });
});

describe('finding review decisions in Markdown and PDF exports', () => {
  const sampleFindings: AuditFinding[] = [
    {
      id: 'f-1',
      priority: 'P0',
      pageNumber: 1,
      location: 'Front View, Zone B2',
      description: 'Undefined datum D in position callout.',
      impact: 'Cannot establish inspection fixture.',
      recommendedFix: 'Add datum feature symbol D.',
      asmeCitation: 'ASME-Y14.5-2018 7.4',
      costImpact: false,
      category: 'GD&T',
      reviewDecision: 'accepted',
    },
    {
      id: 'f-2',
      priority: 'P1',
      pageNumber: 1,
      location: 'Section A-A',
      description: 'Missing surface texture callout on sealing face.',
      impact: 'Leak risk.',
      recommendedFix: 'Specify Ra 1.6 um.',
      costImpact: true,
      category: 'Surface Texture',
      reviewDecision: 'rejected',
    },
    {
      id: 'f-3',
      priority: 'P2',
      pageNumber: 1,
      location: 'Title Block',
      description: 'Secondary scale note unclear.',
      impact: 'Minor drafting ambiguity.',
      recommendedFix: 'Clarify scale.',
      costImpact: false,
      category: 'Title Block',
      reviewDecision: 'false_positive',
    },
    {
      id: 'f-4',
      priority: 'P3',
      pageNumber: 1,
      location: 'General Notes',
      description: 'Suggest grouping notes.',
      impact: 'Readability.',
      recommendedFix: 'Group general notes.',
      costImpact: false,
      category: 'Clarity',
    },
  ];

  it('computes decision counts and includes choices in Markdown export', () => {
    assert.deepEqual(getFindingDecisionCounts(sampleFindings), {
      accepted: 1,
      rejected: 1,
      falsePositive: 1,
      unreviewed: 1,
    });

    assert.ok(formatFindingLine(sampleFindings[0]).startsWith('[Accepted] **Front View, Zone B2:**'));
    assert.ok(formatFindingLine(sampleFindings[1]).startsWith('[Rejected] **Section A-A:**'));
    assert.ok(formatFindingLine(sampleFindings[2]).startsWith('[False positive] **Title Block:**'));
    assert.ok(formatFindingLine(sampleFindings[3]).startsWith('**General Notes:**'));

    const md = formatAuditReportToMarkdown('Bracket Rev B', 'Summary text.', sampleFindings);
    assert.ok(
      md.includes(
        '**Review Decisions:** Accepted: 1 | Rejected: 1 | False positive: 1 | Unreviewed: 1',
      ),
    );
    assert.ok(md.includes('- [Accepted] **Front View, Zone B2:**'));
    assert.ok(md.includes('- [Rejected] **Section A-A:**'));
    assert.ok(md.includes('- [False positive] **Title Block:**'));
  });

  it('generates PDF document cleanly with finding review decisions included', () => {
    const report: DrawingAuditReport = {
      drawingName: 'Bracket Rev B',
      executive_summary: 'Summary text.',
      generalAssessment: 'Summary text.',
      findings: sampleFindings,
      markdown: formatAuditReportToMarkdown('Bracket Rev B', 'Summary text.', sampleFindings),
      analyzedAt: '2026-12-17T12:00:00.000Z',
      rulebookVersion: 'ASME Y14.5-2018',
      ruleCount: 227,
      pageCount: 1,
      modelUsed: 'gemini-4-hydrogen',
    };

    const doc = createAuditReportPdfDocument(report, 'bracket_rev_b.pdf');
    const pdfOutput = doc.output('datauristring');
    assert.ok(pdfOutput.startsWith('data:application/pdf'));
    assert.ok(doc.getNumberOfPages() >= 1);
  });
});

describe('revision sheet comparison and findings diff', () => {
  it('identifies changed, unchanged, added, and removed sheets from fingerprints', () => {
    assert.deepEqual(compareSheetFingerprints(['h1', 'h2', 'h3'], ['h1', 'h2', 'h3']), {
      changedSheets: [],
      unchangedSheets: [1, 2, 3],
      removedSheets: [],
    });

    assert.deepEqual(compareSheetFingerprints(['h1', 'h2', 'h3'], ['h1', 'h2-rev', 'h3', 'h4']), {
      changedSheets: [2, 4],
      unchangedSheets: [1, 3],
      removedSheets: [],
    });

    assert.deepEqual(compareSheetFingerprints(['h1', 'h2', 'h3'], ['h1', 'h2']), {
      changedSheets: [],
      unchangedSheets: [1, 2],
      removedSheets: [3],
    });
  });

  it('classifies new, resolved, and unchanged findings and preserves prior review decisions', () => {
    const previousFindings: AuditFinding[] = [
      {
        id: 'prev-1',
        priority: 'P1',
        pageNumber: 1,
        location: 'Front View, Zone B2',
        description: 'Undefined datum D in position callout.',
        impact: 'Cannot inspect feature.',
        recommendedFix: 'Define datum D on the drawing.',
        asmeCitation: 'ASME-Y14.5-2018 7.4',
        costImpact: false,
        category: 'GD&T',
        reviewDecision: 'accepted',
      },
      {
        id: 'prev-2',
        priority: 'P1',
        pageNumber: 2,
        location: 'Section A-A, Bore',
        description: 'Missing surface texture Ra callout on sealing bore.',
        impact: 'Sealing performance undefined.',
        recommendedFix: 'Add Ra 1.6 um surface texture callout on bore.',
        asmeCitation: 'ASME-Y14.36-2018 4.1',
        costImpact: true,
        category: 'Surface Texture',
        boundingBox: { ymin: 200, xmin: 300, ymax: 260, xmax: 400 },
        reviewDecision: 'false_positive',
      },
      {
        id: 'prev-3',
        priority: 'P0',
        pageNumber: 2,
        location: 'Top View, Flange Holes',
        description: 'Basic dimension missing for bolt circle diameter.',
        impact: 'Hole pattern location is ambiguous.',
        recommendedFix: 'Enclose bolt circle diameter in basic dimension box.',
        costImpact: false,
        category: 'Dimensions',
      },
      {
        id: 'prev-4',
        priority: 'P2',
        pageNumber: 3,
        location: 'Sheet 3 Notes',
        description: 'General tolerance block references outdated standard.',
        impact: 'Ambiguous default tolerance.',
        recommendedFix: 'Update tolerance note.',
        costImpact: false,
        category: 'Title Block',
      },
    ];

    const currentFindings: AuditFinding[] = [
      // Exact match carried forward from unchanged Sheet 1
      {
        id: 'curr-1',
        priority: 'P1',
        pageNumber: 1,
        location: 'Front View, Zone B2',
        description: 'Undefined datum D in position callout.',
        impact: 'Cannot inspect feature.',
        recommendedFix: 'Define datum D on the drawing.',
        asmeCitation: 'ASME-Y14.5-2018 7.4',
        costImpact: false,
        category: 'GD&T',
      },
      // Fuzzy reworded match on changed Sheet 2
      {
        id: 'curr-2',
        priority: 'P1',
        pageNumber: 2,
        location: 'Section A-A Bore',
        description: 'Surface texture Ra callout is missing on the sealing bore.',
        impact: 'Potential seal leakage.',
        recommendedFix: 'Specify Ra 1.6 um surface texture callout on sealing bore.',
        asmeCitation: 'ASME-Y14.36-2018 4.1',
        costImpact: true,
        category: 'Surface Texture',
        boundingBox: { ymin: 205, xmin: 305, ymax: 258, xmax: 398 },
      },
      // Brand new finding introduced on changed Sheet 2
      {
        id: 'curr-3',
        priority: 'P0',
        pageNumber: 2,
        location: 'Detail C, M8 Thread',
        description: 'Thread depth omitted on blind M8x1.25 tapped hole.',
        impact: 'Machinist cannot determine thread engagement depth.',
        recommendedFix: 'Specify minimum full thread depth and tap drill depth.',
        costImpact: false,
        category: 'Threads',
      },
    ];

    const sheetComparison = compareSheetFingerprints(['s1', 's2-old', 's3'], ['s1', 's2-new']);
    const result = computeRevisionFindingsDiff({
      previousFileName: 'housing_rev_a.pdf',
      previousDrawingName: 'Housing Rev A',
      previousAnalyzedAt: '2026-12-17T10:00:00.000Z',
      previousPageCount: 3,
      currentPageCount: 2,
      sheetComparison,
      previousFindings,
      currentFindings,
    });

    assert.deepEqual(result.revisionDiff.changedSheets, [2]);
    assert.deepEqual(result.revisionDiff.unchangedSheets, [1]);
    assert.deepEqual(result.revisionDiff.removedSheets, [3]);
    assert.deepEqual(result.revisionDiff.unchangedFindingIds, ['curr-1', 'curr-2']);
    assert.deepEqual(result.revisionDiff.newFindingIds, ['curr-3']);
    assert.deepEqual(
      result.revisionDiff.resolvedFindings.map((f) => f.id),
      ['prev-3', 'prev-4'],
    );

    // Prior review decisions are preserved on both exact and fuzzy unchanged matches
    assert.equal(result.findings.find((f) => f.id === 'curr-1')?.reviewDecision, 'accepted');
    assert.equal(result.findings.find((f) => f.id === 'curr-2')?.reviewDecision, 'false_positive');
    assert.equal(result.findings.find((f) => f.id === 'curr-3')?.reviewDecision, undefined);
  });
});

describe('getExecutiveVerdict with review decisions', () => {
  it('returns REVISE for active P0/P1 findings and PASS for P2/P3-only findings', () => {
    assert.deepEqual(getExecutiveVerdict([{ priority: 'P0' }, { priority: 'P2' }]), {
      status: 'revise',
      severityTone: 'red',
      label: 'REVISE (2 findings)',
      findingsCount: 2,
    });

    assert.deepEqual(getExecutiveVerdict([{ priority: 'P1', reviewDecision: 'accepted' }]), {
      status: 'revise',
      severityTone: 'amber',
      label: 'REVISE (1 finding)',
      findingsCount: 1,
    });

    assert.deepEqual(getExecutiveVerdict([{ priority: 'P2' }, { priority: 'P3' }]), {
      status: 'pass',
      severityTone: 'green',
      label: 'PASS (only p2 and p3 findings)',
      findingsCount: 2,
    });
  });

  it('ignores rejected and false_positive findings for REVISE vs PASS while reporting dismissed count', () => {
    // Dismissing all P0/P1 findings switches verdict from REVISE to PASS
    const flippedToPass = getExecutiveVerdict([
      { priority: 'P0', reviewDecision: 'false_positive' },
      { priority: 'P1', reviewDecision: 'rejected' },
      { priority: 'P2', reviewDecision: 'accepted' },
    ]);
    assert.deepEqual(flippedToPass, {
      status: 'pass',
      severityTone: 'green',
      label: 'PASS (3 findings, 2 dismissed)',
      findingsCount: 3,
    });

    // Dismissing a P0 while an active P1 remains keeps REVISE with amber tone and dismissed count
    const downgradedTone = getExecutiveVerdict([
      { priority: 'P0', reviewDecision: 'rejected' },
      { priority: 'P1', reviewDecision: 'accepted' },
    ]);
    assert.deepEqual(downgradedTone, {
      status: 'revise',
      severityTone: 'amber',
      label: 'REVISE (2 findings, 1 dismissed)',
      findingsCount: 2,
    });

    // Markdown export reflects the shared verdict label
    const md = formatAuditReportToMarkdown('Bracket Rev C', 'Summary.', [
      {
        id: 'f-1',
        priority: 'P0',
        pageNumber: 1,
        location: 'Front View',
        description: 'False positive callout.',
        impact: 'None.',
        recommendedFix: 'None.',
        costImpact: false,
        category: 'GD&T',
        reviewDecision: 'false_positive',
      },
      {
        id: 'f-2',
        priority: 'P2',
        pageNumber: 1,
        location: 'Notes',
        description: 'Minor note suggestion.',
        impact: 'Clarity.',
        recommendedFix: 'Clarify note.',
        costImpact: false,
        category: 'Clarity',
      },
    ]);
    assert.ok(md.includes('**Verdict:** PASS (2 findings, 1 dismissed)'));
  });
});

describe('reconcile guard', () => {
  it('identifies code-generated finding IDs accurately', () => {
    assert.equal(isCodeGeneratedFindingId('finding-p1-tb-part-number'), true);
    assert.equal(isCodeGeneratedFindingId('finding-p2-p1-undef-datum-d'), true);
    assert.equal(isCodeGeneratedFindingId('finding-p3-p1-drf-constraint-1'), true);
    assert.equal(isCodeGeneratedFindingId('finding-p1-p1-1'), false);
  });

  it('always restores omitted code-generated findings without duplicating kept ones', () => {
    const input = [
      { id: 'finding-p1-tb-part-number' },
      { id: 'finding-p1-tb-revision' },
      { id: 'finding-p2-p1-undef-datum-d' },
      { id: 'finding-p2-p1-drf-constraint-1' },
      { id: 'finding-p1-p1-1' },
      { id: 'finding-p2-p2-2' },
    ];
    // Model kept only one code-generated finding and one model finding (2 of 6 -> fewer than half)
    const modelKept = [{ id: 'finding-p1-tb-part-number' }, { id: 'finding-p1-p1-1' }];

    const result = applyReconcileGuard(input, modelKept);
    assert.deepEqual(
      result.findings.map((f) => f.id),
      [
        'finding-p1-tb-part-number',
        'finding-p1-p1-1',
        'finding-p1-tb-revision',
        'finding-p2-p1-undef-datum-d',
        'finding-p2-p1-drf-constraint-1',
      ],
    );
    assert.deepEqual(result.restoredIds, [
      'finding-p1-tb-revision',
      'finding-p2-p1-undef-datum-d',
      'finding-p2-p1-drf-constraint-1',
    ]);
    assert.equal(result.inputCount, 6);
    assert.equal(result.modelKeptCount, 2);
    assert.equal(result.keptCount, 5);
    assert.equal(result.keptFewerThanHalf, true);
    assert.equal(result.summaryNote, 'Reconciliation merged 6 findings into 5.');
  });

  it('adds summary note only when model keeps fewer than half of input findings', () => {
    const input = [{ id: 'f-1' }, { id: 'f-2' }, { id: 'f-3' }, { id: 'f-4' }];

    // Keeping exactly half (2 of 4) does not trigger the note
    const halfResult = applyReconcileGuard(input, [{ id: 'f-1' }, { id: 'f-2' }]);
    assert.equal(halfResult.keptFewerThanHalf, false);
    assert.equal(halfResult.summaryNote, null);
    assert.equal(
      appendReconcileSummaryNote('Reviewed all sheets.', halfResult.summaryNote),
      'Reviewed all sheets.',
    );

    // Keeping fewer than half (1 of 4) triggers the warning flag and appends the note
    const mergedResult = applyReconcileGuard(input, [{ id: 'f-1' }]);
    assert.equal(mergedResult.keptFewerThanHalf, true);
    assert.equal(mergedResult.summaryNote, 'Reconciliation merged 4 findings into 1.');
    assert.equal(
      appendReconcileSummaryNote('Reviewed all sheets', mergedResult.summaryNote),
      'Reviewed all sheets. Reconciliation merged 4 findings into 1.',
    );
    assert.equal(
      appendReconcileSummaryNote('Reviewed all sheets.', mergedResult.summaryNote),
      'Reviewed all sheets. Reconciliation merged 4 findings into 1.',
    );
  });
});

describe('audit usage aggregation', () => {
  it('sums prompt, cached, thoughts, output, total tokens, and call counts across calls', () => {
    let usage = createEmptyAuditUsage();
    usage = addAuditUsage(usage, {
      promptTokens: 1200,
      cachedTokens: 300,
      thoughtsTokens: 450,
      outputTokens: 250,
      totalTokens: 1900,
      calls: 1,
    });
    usage = addAuditUsage(usage, {
      promptTokens: 2400,
      cachedTokens: 1000,
      thoughtsTokens: 900,
      outputTokens: 600,
      totalTokens: 3900,
      calls: 1,
    });
    usage = addAuditUsage(usage, undefined);

    assert.deepEqual(usage, {
      promptTokens: 3600,
      cachedTokens: 1300,
      thoughtsTokens: 1350,
      outputTokens: 850,
      totalTokens: 5800,
      calls: 2,
    });
  });
});




