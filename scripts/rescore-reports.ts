/**
 * Re-scores saved audit reports with the current post-processing rules, without calling
 * the model. Use it to see what a rule change does to a batch you have already run.
 *
 *   npm run rescore -- <reports-dir> <drawings-dir> [--json out.json]
 *
 * <reports-dir> is searched recursively for report .json files (as exported by the app);
 * <drawings-dir> is searched recursively for the source PDFs. Reports are matched to PDFs
 * by file name with punctuation removed.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

import { applyDocumentLevelFacts, extractSheetFacts, type SheetFacts } from '../src/lib/sheetFacts.ts';
import { CitationIndex, applyFindingPolicy, textLayerFindings } from '../src/lib/findingPolicy.ts';
import { runBatchChecks } from '../src/lib/batchChecks.ts';
import { getExecutiveVerdict, type AuditFinding, type DrawingAuditReport } from '../src/types/audit.ts';

const RULEBOOKS = [
  'src/data/asme-y14.5-2018-audit-rulebook.json',
  'src/data/iso-1101-2017-audit-rulebook.json',
  'src/data/aws-a2.4-2007-audit-rulebook.json',
  'src/data/iso-2553-2019-audit-rulebook.json',
];

function walk(dir: string, ext: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full, ext);
    return entry.name.toLowerCase().endsWith(ext) ? [full] : [];
  });
}

const stem = (file: string) => path.basename(file).replace(/\.[^.]+$/, '');
/** The app names report files after the PDF with every character other than A-Z, 0-9, '.', '-' replaced by '_'. */
const exactKey = (file: string) => stem(file).replace(/[^A-Za-z0-9.-]/g, '_').toUpperCase();
const looseKey = (file: string) => stem(file).replace(/[^A-Za-z0-9]/g, '').toUpperCase();

async function readFacts(pdfPath: string): Promise<{ pageCount: number; facts: SheetFacts[] }> {
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(pdfPath)), verbosity: 0 });
  const pdf = await loadingTask.promise;
  const pages: SheetFacts[] = [];
  for (let n = 1; n <= pdf.numPages; n += 1) {
    const page = await pdf.getPage(n);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const items = content.items.flatMap((item) => ('str' in item ? [item.str] : []));
    pages.push(extractSheetFacts({ pageNumber: n, widthPt: viewport.width, heightPt: viewport.height, items }));
  }
  const pageCount = pdf.numPages;
  await loadingTask.destroy();
  return { pageCount, facts: applyDocumentLevelFacts(pages) };
}

const count = (findings: Array<{ priority: string }>, p: string) => findings.filter((f) => f.priority === p).length;

async function main() {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : null;
  const [reportsDir, drawingsDir] = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--json');
  if (!reportsDir || !drawingsDir) {
    console.error('Usage: npm run rescore -- <reports-dir> <drawings-dir> [--json out.json]');
    process.exit(1);
  }

  const citations = new CitationIndex(
    RULEBOOKS.flatMap((file) => JSON.parse(fs.readFileSync(file, 'utf-8')).rules.map((r: { citation_id: string }) => r.citation_id)),
  );
  const pdfs = walk(drawingsDir, '.pdf');
  const pdfByExactKey = new Map(pdfs.map((p) => [exactKey(p), p]));
  const pdfByLooseKey = new Map(pdfs.map((p) => [looseKey(p), p]));
  const rows: Array<Record<string, string | number>> = [];
  const batchInput: Parameters<typeof runBatchChecks>[0] = [];
  const totals = { before: { P0: 0, P1: 0, P2: 0, P3: 0, revise: 0 }, after: { P0: 0, P1: 0, P2: 0, P3: 0, revise: 0 }, suppressed: 0, downgraded: 0, unknownCitations: 0, textLayer: 0 };

  for (const reportPath of walk(reportsDir, '.json').sort()) {
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf-8')) as DrawingAuditReport;
    if (!Array.isArray(report.findings)) continue;
    const pdfPath = pdfByExactKey.get(exactKey(reportPath)) ?? pdfByLooseKey.get(looseKey(reportPath));
    if (!pdfPath) {
      console.warn(`No PDF found for ${path.basename(reportPath)}; skipped.`);
      continue;
    }
    const { pageCount, facts } = await readFacts(pdfPath);
    batchInput.push({ fileName: path.basename(pdfPath), pageCount, sheets: facts });

    const after: AuditFinding[] = [];
    let suppressed = 0;
    for (const page of facts) {
      const result = applyFindingPolicy(report.findings.filter((f) => f.pageNumber === page.pageNumber), page, citations);
      after.push(...result.findings, ...textLayerFindings({ facts: page, totalPagesInFile: pageCount, includeDocumentLevel: page.pageNumber === 1 }));
      suppressed += result.suppressed.length;
    }

    const before = getExecutiveVerdict(report.findings);
    const now = getExecutiveVerdict(after);
    for (const p of ['P0', 'P1', 'P2', 'P3'] as const) {
      totals.before[p] += count(report.findings, p);
      totals.after[p] += count(after, p);
    }
    totals.before.revise += before.status === 'revise' ? 1 : 0;
    totals.after.revise += now.status === 'revise' ? 1 : 0;
    totals.suppressed += suppressed;
    totals.downgraded += after.filter((f) => f.policyNote?.startsWith('P0 →')).length;
    totals.unknownCitations += after.filter((f) => f.citationStatus === 'unknown').length;
    totals.textLayer += after.filter((f) => f.source === 'text-layer').length;

    rows.push({
      drawing: path.basename(pdfPath, '.pdf').slice(0, 48),
      before: `${count(report.findings, 'P0')}/${count(report.findings, 'P1')}/${count(report.findings, 'P2')}/${count(report.findings, 'P3')}`,
      after: `${count(after, 'P0')}/${count(after, 'P1')}/${count(after, 'P2')}/${count(after, 'P3')}`,
      removed: suppressed,
      downgraded: after.filter((f) => f.policyNote?.startsWith('P0 →')).length,
      textLayer: after.filter((f) => f.source === 'text-layer').map((f) => f.id.split('-').slice(2).join('-')).join(','),
      verdictBefore: before.label,
      verdictAfter: now.label,
    });
  }

  console.table(rows);
  console.log('Findings P0/P1/P2/P3 before:', totals.before, '\nafter:', totals.after);
  console.log(`Removed by pass conditions: ${totals.suppressed}. P0 capped at P1: ${totals.downgraded}. Unknown citations flagged: ${totals.unknownCitations}. Text-layer findings added: ${totals.textLayer}.`);
  const batch = runBatchChecks(batchInput);
  console.log(`\nCross-drawing checks (${batch.length}):`);
  for (const issue of batch) console.log(`- ${issue.priority} ${issue.message}\n    ${issue.files.join('\n    ')}`);
  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ rows, totals, batch }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
