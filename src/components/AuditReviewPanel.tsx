import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Clock, FileUp, RefreshCw } from 'lucide-react';
import {
  AUDIT_STANDARDS,
  WELDING_STANDARDS,
  getExecutiveVerdict,
  normalizeExecutiveSummary,
  type AuditFinding,
  type AuditRunState,
  type AuditStandard,
  type FindingReviewDecision,
} from '../types/audit';
import {
  AuditExportControls,
  AuditMarkdownExportView,
  type BenchmarkSaveState,
} from './AuditExportControls';
import { FindingsList } from './FindingsList';

interface AuditReviewPanelProps {
  fileName: string;
  selectedStandard: AuditStandard;
  auditState: AuditRunState;
  activeFindingId: string | null;
  hoveredFindingId?: string | null;
  canvasFocusSignal?: number;
  onHoverFinding?: (findingId: string | null) => void;
  onSelectFinding: (finding: AuditFinding) => void;
  onSetFindingDecision?: (findingId: string, decision: FindingReviewDecision | undefined) => void;
  benchmarkSaveState?: BenchmarkSaveState;
  onSaveToBenchmark?: () => void;
  onUploadRevision?: () => void;
  onRunAudit: () => void;
  onCancelAudit: () => void;
}

type ReviewViewTab = 'structured' | 'markdown';

export const AuditReviewPanel: React.FC<AuditReviewPanelProps> = ({
  fileName,
  selectedStandard,
  auditState,
  activeFindingId,
  hoveredFindingId = null,
  canvasFocusSignal = 0,
  onHoverFinding,
  onSelectFinding,
  onSetFindingDecision,
  benchmarkSaveState,
  onSaveToBenchmark,
  onUploadRevision,
  onRunAudit,
  onCancelAudit,
}) => {
  const [viewTab, setViewTab] = useState<ReviewViewTab>('structured');
  const [displayPercent, setDisplayPercent] = useState<number>(0);
  const lastRunStartedAtRef = useRef<number | null>(null);

  const analyzingProgress = auditState.status === 'analyzing' ? auditState.progress : null;
  const analyzingStartedAt = auditState.status === 'analyzing' ? auditState.startedAt : null;

  // Smoothly advance visual progress strictly within the active sheet's slice while waiting on the auditor
  useEffect(() => {
    if (!analyzingProgress || analyzingStartedAt === null) {
      lastRunStartedAtRef.current = null;
      setDisplayPercent(0);
      return;
    }

    const basePercent = Math.max(0, Math.min(100, analyzingProgress.percent));
    const isNewRun = lastRunStartedAtRef.current !== analyzingStartedAt;
    lastRunStartedAtRef.current = analyzingStartedAt;

    setDisplayPercent((prev) => (isNewRun ? basePercent : Math.max(prev, basePercent)));

    if (analyzingProgress.stage !== 'auditing' || basePercent >= 98) {
      return;
    }

    const total = Math.max(1, analyzingProgress.totalPages);
    const activeSheetCeiling =
      total === 1
        ? 90
        : Math.min(96, Math.round((analyzingProgress.currentPage / total) * 100) - 3);

    if (activeSheetCeiling <= basePercent) {
      return;
    }

    const timer = window.setInterval(() => {
      setDisplayPercent((prev) => {
        if (prev >= activeSheetCeiling) return prev;
        const remaining = activeSheetCeiling - prev;
        const step = Math.max(0.4, remaining * 0.08);
        return Math.min(activeSheetCeiling, Number((prev + step).toFixed(1)));
      });
    }, 650);

    return () => window.clearInterval(timer);
  }, [analyzingProgress, analyzingStartedAt]);

  const report = auditState.status === 'complete' ? auditState.report : null;
  const activeStandardLabel = useMemo(() => {
    if (report) return report.rulebookVersion;
    if (auditState.status === 'analyzing' || auditState.status === 'queued') {
      if (auditState.isAssembly && auditState.isWelded && auditState.weldingStandard) {
        return `${auditState.standard} + ${auditState.weldingStandard}`;
      }
      if (auditState.isAssembly) {
        return `${auditState.standard} (Assembly)`;
      }
      return auditState.standard;
    }
    return selectedStandard;
  }, [report, auditState, selectedStandard]);

  const activeRuleCount = useMemo(() => {
    if (report) return report.ruleCount;
    const baseStandard =
      auditState.status === 'analyzing' || auditState.status === 'queued'
        ? auditState.standard
        : selectedStandard;
    const baseCount = AUDIT_STANDARDS[baseStandard].ruleCount;
    if (
      (auditState.status === 'analyzing' || auditState.status === 'queued') &&
      auditState.isAssembly &&
      auditState.isWelded &&
      auditState.weldingStandard
    ) {
      return baseCount + WELDING_STANDARDS[auditState.weldingStandard].ruleCount;
    }
    return baseCount;
  }, [report, auditState, selectedStandard]);

  // Switch back to the structured findings list when a marker is clicked on the PDF canvas
  useEffect(() => {
    if (canvasFocusSignal <= 0 || !activeFindingId || !report) return;
    if (report.findings.some((f) => f.id === activeFindingId)) {
      setViewTab('structured');
    }
  }, [canvasFocusSignal, activeFindingId, report]);

  return (
    <aside
      aria-label="Engineering Design Review"
      className="w-full lg:w-[46%] xl:w-[44%] min-w-0 lg:min-w-[440px] max-w-full bg-white dark:bg-slate-900 border-t lg:border-t-0 lg:border-l border-slate-200 dark:border-slate-800 flex flex-col min-h-0 transition-colors duration-200"
    >
      {/* Panel Header */}
      <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 space-y-3 shrink-0">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50 truncate">
              Design Review
            </h2>
            <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
              <span>{activeStandardLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{activeRuleCount} rules</span>
              {report && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {report.findings.length} {report.findings.length === 1 ? 'finding' : 'findings'}
                  </span>
                </>
              )}
            </div>
          </div>

          {auditState.status !== 'analyzing' && auditState.status !== 'queued' && (
            <div className="flex items-center gap-1.5 shrink-0">
              {report && onUploadRevision && (
                <button
                  type="button"
                  onClick={onUploadRevision}
                  title="Upload a new revision of this drawing and re-check only changed sheets"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  <FileUp className="w-3.5 h-3.5" />
                  <span>Upload Revision</span>
                </button>
              )}
              <button
                type="button"
                onClick={onRunAudit}
                title="Re-run engineering review"
                aria-label="Re-run engineering review"
                className="p-1.5 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {report && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center p-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg border border-slate-200/80 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setViewTab('structured')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  viewTab === 'structured'
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                Findings
              </button>
              <button
                type="button"
                onClick={() => setViewTab('markdown')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  viewTab === 'markdown'
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                Markdown
              </button>
            </div>

            <AuditExportControls
              report={report}
              fileName={fileName}
              benchmarkSaveState={benchmarkSaveState}
              onSaveToBenchmark={onSaveToBenchmark}
            />
          </div>
        )}
      </div>

      {/* State 0: Queued in Batch */}
      {auditState.status === 'queued' && (
        <div className="flex-1 flex flex-col items-center justify-center px-8 py-12 text-center">
          <div className="w-10 h-10 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center mb-4">
            <Clock className="w-5 h-5" />
          </div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Queued for sequential batch audit
          </h3>
          <p className="mt-1 text-xs font-mono tabular-nums text-blue-700 dark:text-sky-400">
            Position #{auditState.queuePosition} of {auditState.totalInBatch} · {activeStandardLabel}
          </p>
          <p className="mt-2.5 max-w-sm text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Earlier drawings in the batch are currently being audited in the background. You can
            inspect this sheet now and findings will appear automatically once its turn finishes.
          </p>
          <button
            type="button"
            onClick={onCancelAudit}
            className="mt-6 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            Skip from Queue
          </button>
        </div>
      )}

      {/* State 1: Analyzing */}
      {auditState.status === 'analyzing' && (
        <div className="flex-1 overflow-y-auto px-6 py-6">
          <div className="pb-5 border-b border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-4 h-4 mt-0.5 border-2 border-slate-300 dark:border-slate-700 border-t-blue-700 dark:border-t-sky-400 rounded-full animate-spin shrink-0" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Analyzing drawing for manufacturing review
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    {auditState.isAssembly && auditState.isWelded && auditState.weldingStandard
                      ? `Checking GD&T / GPS callouts, BOM-to-balloon quantities, welding symbols (${auditState.weldingStandard}), title block completeness, and high-cost machining drivers against ${activeRuleCount} ${activeStandardLabel} rules.`
                      : auditState.isAssembly
                        ? `Checking GD&T / GPS callouts, BOM vs. balloon quantities across views, mating interfaces, title block completeness, and high-cost machining drivers against ${activeRuleCount} ${activeStandardLabel} rules.`
                        : `Checking GD&T / GPS callouts, datum reference frames, tolerance stackups, title block completeness, and high-cost machining drivers against ${activeRuleCount} ${activeStandardLabel} rules.`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onCancelAudit}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
            </div>

            {/* Drawing Processing Progress Bar */}
            {analyzingProgress && (
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="font-medium text-slate-700 dark:text-slate-200 truncate">
                    {analyzingProgress.statusText}
                  </span>
                  <div className="flex items-center gap-1.5 font-mono tabular-nums shrink-0">
                    <span className="text-slate-500 dark:text-slate-400">
                      {analyzingProgress.processedPages} / {analyzingProgress.totalPages}{' '}
                      {analyzingProgress.totalPages === 1 ? 'sheet' : 'sheets'}
                    </span>
                    <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-semibold text-blue-700 dark:text-sky-400">
                      {Math.round(displayPercent)}%
                    </span>
                  </div>
                </div>

                <div
                  role="progressbar"
                  aria-label="Drawing analysis progress"
                  aria-valuenow={Math.round(displayPercent)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuetext={`${analyzingProgress.processedPages} of ${analyzingProgress.totalPages} sheets processed (${Math.round(displayPercent)}%)`}
                  className="relative h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80"
                >
                  <div
                    className="relative h-full rounded-full bg-blue-700 dark:bg-sky-400 transition-[width] duration-300 ease-out overflow-hidden"
                    style={{ width: `${Math.max(2, Math.min(100, displayPercent))}%` }}
                  >
                    {displayPercent < 100 && (
                      <div
                        aria-hidden="true"
                        className="absolute inset-0 bg-gradient-to-r from-transparent via-white/30 dark:via-white/25 to-transparent animate-pulse"
                      />
                    )}
                  </div>
                </div>

                {/* Per-sheet visual progress ticks for multi-page engineering drawings */}
                {analyzingProgress.totalPages > 1 && analyzingProgress.totalPages <= 24 && (
                  <div
                    className="flex items-center gap-1 pt-0.5"
                    aria-label={`Sheet progress: ${analyzingProgress.processedPages} of ${analyzingProgress.totalPages} completed`}
                  >
                    {Array.from({ length: analyzingProgress.totalPages }, (_, idx) => {
                      const sheetNum = idx + 1;
                      const isDone = sheetNum <= analyzingProgress.processedPages;
                      const isActive =
                        sheetNum === analyzingProgress.currentPage && !isDone;
                      return (
                        <span
                          key={sheetNum}
                          title={`Sheet ${sheetNum}: ${
                            isDone ? 'Audited' : isActive ? 'Processing' : 'Queued'
                          }`}
                          className={`h-1 flex-1 rounded-full transition-colors duration-300 ${
                            isDone
                              ? 'bg-blue-700 dark:bg-sky-400'
                              : isActive
                                ? 'bg-blue-400 dark:bg-sky-400/60 animate-pulse'
                                : 'bg-slate-200 dark:bg-slate-800'
                          }`}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Geometry-matched Skeleton Rows */}
          <div className="mt-5 space-y-6 animate-pulse" aria-hidden="true">
            <div className="space-y-2">
              <div className="h-3.5 w-32 bg-slate-200 dark:bg-slate-800 rounded" />
              <div className="h-3.5 w-full bg-slate-100 dark:bg-slate-800/70 rounded" />
              <div className="h-3.5 w-5/6 bg-slate-100 dark:bg-slate-800/70 rounded" />
            </div>
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="pt-5 border-t border-slate-100 dark:border-slate-800 space-y-2.5"
              >
                <div className="flex items-center gap-2">
                  <div className="h-3.5 w-8 bg-slate-200 dark:bg-slate-800 rounded" />
                  <div className="h-3.5 w-40 bg-slate-200 dark:bg-slate-800 rounded" />
                  <div className="h-3.5 w-28 bg-slate-100 dark:bg-slate-800/70 rounded" />
                </div>
                <div className="h-3.5 w-full bg-slate-100 dark:bg-slate-800/70 rounded" />
                <div className="h-3.5 w-11/12 bg-slate-100 dark:bg-slate-800/70 rounded" />
                <div className="h-3.5 w-4/5 bg-slate-100 dark:bg-slate-800/70 rounded" />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* State 2: Idle (e.g., cancelled) */}
      {auditState.status === 'idle' && (
        <div className="flex-1 flex flex-col items-center justify-center px-8 py-12 text-center">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Ready to review drawing
          </h3>
          <p className="mt-2 max-w-sm text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Run a formal Senior Mechanical Engineer design review against the {selectedStandard}{' '}
            rulebook to categorize P0–P3 findings and flag manufacturing cost drivers.
          </p>
          <button
            type="button"
            onClick={onRunAudit}
            className="mt-6 px-5 py-2.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 rounded-lg transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900"
          >
            Run Design Review
          </button>
        </div>
      )}

      {/* State 3: Error */}
      {auditState.status === 'error' && (
        <div className="flex-1 px-6 py-8">
          <div
            role="alert"
            className="p-5 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900/60 rounded-lg text-sm text-red-900 dark:text-red-200"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-red-700 dark:text-red-400 mt-0.5 shrink-0" />
              <div className="min-w-0">
                <p className="font-semibold text-red-900 dark:text-red-200">
                  Drawing analysis could not complete
                </p>
                <p className="mt-1.5 text-red-800 dark:text-red-300 leading-relaxed break-words">
                  {auditState.message}
                </p>
                <div className="mt-4">
                  <button
                    type="button"
                    onClick={onRunAudit}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry Design Review</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* State 4: Complete Report */}
      {report && (
        <>
          {/* Executive Assessment Header Card (above categorized itemized findings) */}
          {(() => {
            const verdict = getExecutiveVerdict(report.findings);
            const summaryParagraph = normalizeExecutiveSummary(
              report.executive_summary || report.generalAssessment,
            );
            const cardBorder =
              verdict.severityTone === 'red'
                ? 'border-red-200 dark:border-red-900/70'
                : verdict.severityTone === 'amber'
                  ? 'border-amber-200 dark:border-amber-900/70'
                  : 'border-emerald-200 dark:border-emerald-900/70';
            const bannerStyle =
              verdict.severityTone === 'red'
                ? 'bg-red-50/90 dark:bg-red-950/50 border-b border-red-200/80 dark:border-red-900/60 text-red-800 dark:text-red-300'
                : verdict.severityTone === 'amber'
                  ? 'bg-amber-50/90 dark:bg-amber-950/45 border-b border-amber-200/80 dark:border-amber-900/60 text-amber-900 dark:text-amber-300'
                  : 'bg-emerald-50/90 dark:bg-emerald-950/45 border-b border-emerald-200/80 dark:border-emerald-900/60 text-emerald-800 dark:text-emerald-300';
            const dotColor =
              verdict.severityTone === 'red'
                ? 'bg-red-600 dark:bg-red-400'
                : verdict.severityTone === 'amber'
                  ? 'bg-amber-500 dark:bg-amber-400'
                  : 'bg-emerald-600 dark:bg-emerald-400';

            return (
              <div className="px-6 py-4 bg-slate-50/70 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800 shrink-0">
                <section
                  aria-label="Executive Assessment"
                  className={`rounded-xl border ${cardBorder} bg-white dark:bg-slate-900 overflow-hidden shadow-2xs`}
                >
                  {/* 1. Verdict Banner */}
                  <div
                    className={`px-4 py-2.5 flex items-center justify-between gap-3 ${bannerStyle}`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        aria-hidden="true"
                        className={`w-2.5 h-2.5 rounded-full shrink-0 ${dotColor}`}
                      />
                      {verdict.status === 'revise' ? (
                        <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                      )}
                      <h3 className="text-sm font-bold tracking-tight truncate">
                        {verdict.label}
                      </h3>
                    </div>

                    <span
                      className="text-xs font-medium text-slate-600 dark:text-slate-300 truncate max-w-[42%]"
                      title={report.drawingName}
                    >
                      {report.drawingName}
                    </span>
                  </div>

                  {/* 2. 1-Paragraph Assessment Block */}
                  <div className="px-4 py-3 max-h-36 overflow-y-auto">
                    <p className="text-[13px] text-slate-800 dark:text-slate-200 leading-relaxed">
                      {summaryParagraph}
                    </p>
                  </div>
                </section>
              </div>
            );
          })()}

          {viewTab === 'markdown' ? (
            <AuditMarkdownExportView markdown={report.markdown} />
          ) : (
            <FindingsList
              report={report}
              selectedStandard={selectedStandard}
              activeFindingId={activeFindingId}
              hoveredFindingId={hoveredFindingId}
              canvasFocusSignal={canvasFocusSignal}
              onHoverFinding={onHoverFinding}
              onSelectFinding={onSelectFinding}
              onSetFindingDecision={onSetFindingDecision}
            />
          )}

          {(report.usage || report.reasoningDepth) && (
            <footer
              aria-label="Audit usage summary"
              className="px-6 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/90 flex items-center justify-between gap-3 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0"
            >
              <div className="flex items-center gap-2 min-w-0 truncate">
                {report.usage && (
                  <span
                    title={`Prompt: ${report.usage.promptTokens.toLocaleString()} · Cached: ${report.usage.cachedTokens.toLocaleString()} · Thoughts: ${report.usage.thoughtsTokens.toLocaleString()} · Output: ${report.usage.outputTokens.toLocaleString()} · Calls: ${report.usage.calls}`}
                  >
                    {report.usage.totalTokens.toLocaleString()} tokens
                    {report.usage.calls > 0
                      ? ` (${report.usage.calls} ${report.usage.calls === 1 ? 'call' : 'calls'})`
                      : ''}
                  </span>
                )}
                {report.usage && report.reasoningDepth && <span aria-hidden="true">·</span>}
                {report.reasoningDepth && (
                  <span>Depth: {report.reasoningDepth === 'deep' ? 'Deep' : 'Standard'}</span>
                )}
              </div>
              <span className="truncate">{report.modelUsed}</span>
            </footer>
          )}
        </>
      )}
    </aside>
  );
};
