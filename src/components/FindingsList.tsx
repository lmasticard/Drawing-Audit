import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Crosshair,
  Flag,
  GitCompareArrows,
  Search,
  X,
} from 'lucide-react';
import {
  FINDING_REVIEW_DECISION_LABELS,
  PRIORITY_META,
  PRIORITY_ORDER,
  isWeldingFinding,
  type AuditFinding,
  type AuditPriority,
  type AuditStandard,
  type DrawingAuditReport,
  type FindingReviewDecision,
  type RevisionDiffStatus,
} from '../types/audit';

type PriorityFilter = 'ALL' | AuditPriority;
type DiffFilter = 'ALL' | RevisionDiffStatus;

function formatSheetList(sheets: number[]): string {
  if (sheets.length === 0) return 'none';
  if (sheets.length === 1) return `Sheet ${sheets[0]}`;
  return `Sheets ${sheets.join(', ')}`;
}

const PRIORITY_TEXT_STYLE: Record<AuditPriority, string> = {
  P0: 'text-red-700 dark:text-red-400',
  P1: 'text-orange-700 dark:text-orange-400',
  P2: 'text-amber-700 dark:text-amber-400',
  P3: 'text-slate-600 dark:text-slate-300',
};

const PRIORITY_HEADER_BG: Record<AuditPriority, string> = {
  P0: 'bg-red-50/60 dark:bg-red-950/40',
  P1: 'bg-orange-50/50 dark:bg-orange-950/35',
  P2: 'bg-amber-50/50 dark:bg-amber-950/35',
  P3: 'bg-slate-50 dark:bg-slate-800/80',
};

interface FindingsListProps {
  report: DrawingAuditReport;
  selectedStandard: AuditStandard;
  activeFindingId: string | null;
  hoveredFindingId?: string | null;
  canvasFocusSignal?: number;
  onHoverFinding?: (findingId: string | null) => void;
  onSelectFinding: (finding: AuditFinding) => void;
  onSetFindingDecision?: (findingId: string, decision: FindingReviewDecision | undefined) => void;
}

const DECISION_TEXT_STYLE: Record<FindingReviewDecision, string> = {
  accepted: 'text-emerald-700 dark:text-emerald-400',
  rejected: 'text-red-700 dark:text-red-400',
  false_positive: 'text-purple-700 dark:text-purple-400',
};

export const FindingsList: React.FC<FindingsListProps> = ({
  report,
  selectedStandard,
  activeFindingId,
  hoveredFindingId = null,
  canvasFocusSignal = 0,
  onHoverFinding,
  onSelectFinding,
  onSetFindingDecision,
}) => {
  const [priorityFilter, setPriorityFilter] = useState<PriorityFilter>('ALL');
  const [diffFilter, setDiffFilter] = useState<DiffFilter>('ALL');
  const [costImpactOnly, setCostImpactOnly] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const findingItemRefs = useRef<Record<string, HTMLLIElement | null>>({});
  const pendingScrollIdRef = useRef<string | null>(null);

  const revisionDiff = report.revisionDiff ?? null;

  const { newFindingIdSet, unchangedFindingIdSet } = useMemo(() => {
    return {
      newFindingIdSet: new Set(revisionDiff?.newFindingIds ?? []),
      unchangedFindingIdSet: new Set(revisionDiff?.unchangedFindingIds ?? []),
    };
  }, [revisionDiff]);

  useEffect(() => {
    if (!revisionDiff) {
      setDiffFilter('ALL');
    }
  }, [revisionDiff]);

  const counts = useMemo(() => {
    const base = { ALL: 0, P0: 0, P1: 0, P2: 0, P3: 0, COST: 0 };
    base.ALL = report.findings.length;
    for (const f of report.findings) {
      base[f.priority] += 1;
      if (f.costImpact) base.COST += 1;
    }
    return base;
  }, [report]);

  const matchesSearchAndMeta = (f: AuditFinding, q: string) => {
    if (priorityFilter !== 'ALL' && f.priority !== priorityFilter) return false;
    if (costImpactOnly && !f.costImpact) return false;
    if (!q) return true;
    return (
      f.location.toLowerCase().includes(q) ||
      f.description.toLowerCase().includes(q) ||
      f.impact.toLowerCase().includes(q) ||
      f.recommendedFix.toLowerCase().includes(q) ||
      (f.asmeCitation?.toLowerCase().includes(q) ?? false) ||
      (f.unverifiedCitation && 'unverified citation'.includes(q)) ||
      f.category.toLowerCase().includes(q)
    );
  };

  const filteredFindings = useMemo(() => {
    if (revisionDiff && diffFilter === 'resolved') {
      return [];
    }
    const q = searchQuery.trim().toLowerCase();
    return report.findings.filter((f) => {
      if (revisionDiff && diffFilter === 'new' && !newFindingIdSet.has(f.id)) return false;
      if (revisionDiff && diffFilter === 'unchanged' && !unchangedFindingIdSet.has(f.id)) {
        return false;
      }
      return matchesSearchAndMeta(f, q);
    });
  }, [
    report,
    priorityFilter,
    costImpactOnly,
    searchQuery,
    revisionDiff,
    diffFilter,
    newFindingIdSet,
    unchangedFindingIdSet,
  ]);

  const filteredResolvedFindings = useMemo(() => {
    if (!revisionDiff) return [];
    if (diffFilter === 'new' || diffFilter === 'unchanged') return [];
    const q = searchQuery.trim().toLowerCase();
    return revisionDiff.resolvedFindings.filter((f) => matchesSearchAndMeta(f, q));
  }, [revisionDiff, diffFilter, priorityFilter, costImpactOnly, searchQuery]);

  const findingNumberMap = useMemo(() => {
    const map = new Map<string, number>();
    report.findings.forEach((f, idx) => {
      map.set(f.id, idx + 1);
    });
    return map;
  }, [report]);

  const showWeldingSection = useMemo(() => {
    return (
      Boolean(report.isWelded && report.weldingStandard) ||
      report.findings.some((f) => isWeldingFinding(f))
    );
  }, [report]);

  const { gdtFindings, weldingFindings } = useMemo(() => {
    if (!showWeldingSection) {
      return { gdtFindings: filteredFindings, weldingFindings: [] as AuditFinding[] };
    }
    const gdt: AuditFinding[] = [];
    const welding: AuditFinding[] = [];
    for (const f of filteredFindings) {
      if (isWeldingFinding(f)) {
        welding.push(f);
      } else {
        gdt.push(f);
      }
    }
    return { gdtFindings: gdt, weldingFindings: welding };
  }, [filteredFindings, showWeldingSection]);

  // When a marker is clicked on the PDF canvas, reveal its card if hidden by filters
  useEffect(() => {
    if (canvasFocusSignal <= 0 || !activeFindingId) return;
    const target = report.findings.find((f) => f.id === activeFindingId);
    if (!target) return;

    pendingScrollIdRef.current = activeFindingId;
    setPriorityFilter((prev) => (prev === 'ALL' || target.priority === prev ? prev : 'ALL'));
    setDiffFilter((prev) => (prev === 'resolved' ? 'ALL' : prev));
    setCostImpactOnly((prev) => (!prev || target.costImpact ? prev : false));
    setSearchQuery((prev) => (prev.trim() ? '' : prev));
  }, [canvasFocusSignal, activeFindingId, report]);

  // Scroll the newly revealed card into view once rendered in the structured list
  useEffect(() => {
    const targetId = pendingScrollIdRef.current;
    if (!targetId) return;
    if (!filteredFindings.some((f) => f.id === targetId)) return;

    const frame = window.requestAnimationFrame(() => {
      const node = findingItemRefs.current[targetId];
      if (node) {
        node.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        pendingScrollIdRef.current = null;
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [canvasFocusSignal, filteredFindings]);

  const buildPriorityGroups = (items: AuditFinding[]) => {
    const groups: Array<{ priority: AuditPriority; items: AuditFinding[] }> = [];
    for (const priority of PRIORITY_ORDER) {
      if (priorityFilter !== 'ALL' && priorityFilter !== priority) continue;
      groups.push({
        priority,
        items: items.filter((f) => f.priority === priority),
      });
    }
    return groups;
  };

  const renderPriorityList = (sectionItems: AuditFinding[], keyPrefix: string) => {
    const groups = buildPriorityGroups(sectionItems);
    return (
      <div className="divide-y divide-slate-200 dark:divide-slate-800">
        {groups.map(({ priority, items }) => {
          const meta = PRIORITY_META[priority];
          return (
            <section
              key={`${keyPrefix}-${priority}`}
              aria-label={`${keyPrefix} ${meta.headingLabel}`}
            >
              {/* Priority Group Header */}
              <div
                className={`sticky top-0 z-10 px-6 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 backdrop-blur-xs ${PRIORITY_HEADER_BG[priority]}`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`text-xs font-bold font-mono ${PRIORITY_TEXT_STYLE[priority]}`}>
                    {priority}
                  </span>
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {meta.headingLabel.replace(`${priority} `, '').replace(/^\(|\)$/g, '')}
                  </span>
                </div>
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                  {items.length}
                </span>
              </div>

              {items.length === 0 ? (
                <div className="px-6 py-4 text-xs text-slate-500 dark:text-slate-400">
                  No {meta.headingLabel} issues identified.
                </div>
              ) : (
                <ul className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {items.map((finding) => {
                    const isSelected = finding.id === activeFindingId;
                    const isHovered = finding.id === hoveredFindingId;
                    const findingNum = findingNumberMap.get(finding.id);
                    return (
                      <li
                        key={finding.id}
                        ref={(el) => {
                          findingItemRefs.current[finding.id] = el;
                        }}
                        onMouseEnter={() => onHoverFinding?.(finding.id)}
                        onMouseLeave={() => onHoverFinding?.(null)}
                        className={`transition-colors ${
                          isSelected
                            ? 'bg-blue-50/70 dark:bg-sky-950/50 ring-1 ring-inset ring-blue-200 dark:ring-sky-700'
                            : isHovered
                              ? 'bg-slate-50 dark:bg-slate-800/70'
                              : 'hover:bg-slate-50/90 dark:hover:bg-slate-800/60'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectFinding(finding)}
                          className="w-full text-left px-6 pt-4 pb-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
                        >
                          {/* Unboxed Metadata Row (Zero-Pill Discipline) */}
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                            <span
                              className={`font-mono font-semibold ${PRIORITY_TEXT_STYLE[finding.priority]}`}
                            >
                              {finding.priority}
                              {findingNum !== undefined ? ` #${findingNum}` : ''}
                            </span>
                            <span
                              className="text-slate-300 dark:text-slate-600"
                              aria-hidden="true"
                            >
                              ·
                            </span>
                            <span className="font-semibold text-slate-900 dark:text-slate-100">
                              {finding.location}
                            </span>
                            {report.pageCount > 1 && (
                              <>
                                <span
                                  className="text-slate-300 dark:text-slate-600"
                                  aria-hidden="true"
                                >
                                  ·
                                </span>
                                <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                  Sheet {finding.pageNumber}
                                </span>
                              </>
                            )}
                            {finding.unverifiedCitation ? (
                              <>
                                <span
                                  className="text-slate-300 dark:text-slate-600"
                                  aria-hidden="true"
                                >
                                  ·
                                </span>
                                <span className="font-mono text-amber-700 dark:text-amber-400">
                                  unverified citation
                                </span>
                              </>
                            ) : finding.asmeCitation ? (
                              <>
                                <span
                                  className="text-slate-300 dark:text-slate-600"
                                  aria-hidden="true"
                                >
                                  ·
                                </span>
                                <span className="font-mono text-blue-700 dark:text-sky-400">
                                  {finding.asmeCitation}
                                </span>
                              </>
                            ) : null}
                            {finding.boundingBox && (
                              <>
                                <span
                                  className="text-slate-300 dark:text-slate-600"
                                  aria-hidden="true"
                                >
                                  ·
                                </span>
                                <span
                                  className="inline-flex items-center gap-1 font-mono text-slate-500 dark:text-slate-400"
                                  title="Located on drawing overlay"
                                >
                                  <Crosshair className="w-3 h-3 text-blue-600 dark:text-sky-400" />
                                  <span>Pinned</span>
                                </span>
                              </>
                            )}
                            {finding.costImpact && (
                              <>
                                <span
                                  className="text-slate-300 dark:text-slate-600"
                                  aria-hidden="true"
                                >
                                  ·
                                </span>
                                <span className="font-medium text-amber-800 dark:text-amber-400">
                                  High cost impact
                                </span>
                              </>
                            )}
                            {revisionDiff && (
                              <>
                                <span
                                  className="text-slate-300 dark:text-slate-600"
                                  aria-hidden="true"
                                >
                                  ·
                                </span>
                                <span
                                  className={`font-semibold ${
                                    newFindingIdSet.has(finding.id)
                                      ? 'text-blue-700 dark:text-sky-400'
                                      : 'text-slate-500 dark:text-slate-400'
                                  }`}
                                >
                                  {newFindingIdSet.has(finding.id) ? 'New' : 'Unchanged'}
                                </span>
                              </>
                            )}
                            {finding.reviewDecision && (
                              <>
                                <span
                                  className="text-slate-300 dark:text-slate-600"
                                  aria-hidden="true"
                                >
                                  ·
                                </span>
                                <span
                                  className={`font-semibold ${DECISION_TEXT_STYLE[finding.reviewDecision]}`}
                                >
                                  {FINDING_REVIEW_DECISION_LABELS[finding.reviewDecision]}
                                </span>
                              </>
                            )}
                          </div>

                          {/* Issue -> Impact -> Recommended Fix */}
                          <div className="mt-2 space-y-1.5 text-[13px] leading-relaxed">
                            <p className="text-slate-900 dark:text-slate-100">
                              {finding.description}
                            </p>
                            <p className="text-slate-600 dark:text-slate-400">
                              <span className="font-medium text-slate-700 dark:text-slate-300">
                                Impact:{' '}
                              </span>
                              {finding.impact}
                            </p>
                            <p className="text-slate-700 dark:text-slate-300">
                              <span className="font-medium text-slate-900 dark:text-slate-100">
                                Recommended fix:{' '}
                              </span>
                              {finding.recommendedFix}
                            </p>
                            {finding.policyNote && (
                              <p className="text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                                {finding.policyNote}
                              </p>
                            )}
                          </div>
                        </button>

                        {onSetFindingDecision && (
                          <div
                            className="px-6 pb-3.5 flex flex-wrap items-center gap-1.5"
                            role="group"
                            aria-label={`Review decision for finding ${findingNum ?? finding.id}`}
                          >
                            {(
                              [
                                {
                                  value: 'accepted',
                                  label: 'Accept',
                                  icon: Check,
                                  activeClass:
                                    'bg-emerald-600 text-white border-emerald-600 dark:bg-emerald-500 dark:text-slate-950 dark:border-emerald-500',
                                  idleClass:
                                    'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-emerald-300 hover:text-emerald-700 dark:hover:border-emerald-700 dark:hover:text-emerald-300',
                                },
                                {
                                  value: 'rejected',
                                  label: 'Reject',
                                  icon: X,
                                  activeClass:
                                    'bg-red-600 text-white border-red-600 dark:bg-red-500 dark:text-slate-950 dark:border-red-500',
                                  idleClass:
                                    'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-red-300 hover:text-red-700 dark:hover:border-red-700 dark:hover:text-red-300',
                                },
                                {
                                  value: 'false_positive',
                                  label: 'False positive',
                                  icon: Flag,
                                  activeClass:
                                    'bg-purple-600 text-white border-purple-600 dark:bg-purple-500 dark:text-slate-950 dark:border-purple-500',
                                  idleClass:
                                    'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-purple-300 hover:text-purple-700 dark:hover:border-purple-700 dark:hover:text-purple-300',
                                },
                              ] as const
                            ).map(({ value, label, icon: Icon, activeClass, idleClass }) => {
                              const isActive = finding.reviewDecision === value;
                              return (
                                <button
                                  key={value}
                                  type="button"
                                  aria-pressed={isActive}
                                  onClick={() =>
                                    onSetFindingDecision(
                                      finding.id,
                                      isActive ? undefined : value,
                                    )
                                  }
                                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                                    isActive ? activeClass : idleClass
                                  }`}
                                >
                                  <Icon className="w-3 h-3" />
                                  <span>{label}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    );
  };

  const baseStandardTitle = report.rulebookVersion.split(' + ')[0] || selectedStandard;
  const suppressedFindings = report.suppressedFindings ?? [];

  const renderSuppressedSection = () => {
    if (suppressedFindings.length === 0) return null;
    return (
      <section
        aria-label="Removed by text-layer check"
        className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40"
      >
        <details className="group">
          <summary className="px-6 py-3 cursor-pointer select-none list-none flex items-center justify-between gap-3 text-xs font-medium text-slate-600 dark:text-slate-400 hover:bg-slate-100/70 dark:hover:bg-slate-800/50 transition-colors">
            <span className="inline-flex items-center gap-2">
              <ChevronDown
                className="w-3.5 h-3.5 text-slate-400 transition-transform -rotate-90 group-open:rotate-0 shrink-0"
                aria-hidden="true"
              />
              <span>Removed by text-layer check ({suppressedFindings.length})</span>
            </span>
            <span className="font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
              {suppressedFindings.length}
            </span>
          </summary>
          <ul className="divide-y divide-slate-200/70 dark:divide-slate-800/80 border-t border-slate-200/70 dark:border-slate-800/80">
            {suppressedFindings.map((item, idx) => (
              <li
                key={`suppressed-${item.finding.id}-${idx}`}
                className="px-6 py-3 space-y-1"
              >
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                  <span
                    className={`font-mono font-semibold ${PRIORITY_TEXT_STYLE[item.finding.priority]}`}
                  >
                    {item.finding.priority}
                  </span>
                  <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    {item.finding.location}
                  </span>
                  <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-mono text-slate-500 dark:text-slate-400">
                    Sheet {item.finding.pageNumber}
                  </span>
                  {item.finding.asmeCitation && (
                    <>
                      <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-mono text-slate-500 dark:text-slate-400">
                        {item.finding.asmeCitation}
                      </span>
                    </>
                  )}
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  {item.finding.description}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                  <span className="font-medium text-slate-600 dark:text-slate-300">Reason: </span>
                  {item.reason}
                </p>
              </li>
            ))}
          </ul>
        </details>
      </section>
    );
  };

  const renderResolvedSection = () => {
    if (!revisionDiff || filteredResolvedFindings.length === 0) return null;
    return (
      <section
        aria-label="Resolved findings"
        className="border-t-2 border-emerald-200 dark:border-emerald-900/70"
      >
        <div className="sticky top-0 z-10 px-6 py-2.5 bg-emerald-50/85 dark:bg-emerald-950/50 border-b border-emerald-200 dark:border-emerald-900/60 flex items-center justify-between gap-3 backdrop-blur-xs">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2
              className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0"
              aria-hidden="true"
            />
            <span className="text-xs font-semibold text-emerald-900 dark:text-emerald-200 truncate">
              Resolved since {revisionDiff.previousFileName}
            </span>
          </div>
          <span className="text-xs font-mono tabular-nums text-emerald-700 dark:text-emerald-400 shrink-0">
            {filteredResolvedFindings.length}
          </span>
        </div>

        <ul className="divide-y divide-slate-100 dark:divide-slate-800/80">
          {filteredResolvedFindings.map((finding, idx) => (
            <li
              key={`resolved-${finding.id}-${idx}`}
              className="px-6 py-4 bg-emerald-50/25 dark:bg-emerald-950/15"
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                <span className={`font-mono font-semibold ${PRIORITY_TEXT_STYLE[finding.priority]}`}>
                  {finding.priority}
                </span>
                <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                  ·
                </span>
                <span className="font-semibold text-slate-700 dark:text-slate-300 line-through decoration-emerald-600/60">
                  {finding.location}
                </span>
                {revisionDiff.previousPageCount > 1 && (
                  <>
                    <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      Sheet {finding.pageNumber}
                    </span>
                  </>
                )}
                <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                  ·
                </span>
                <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                  Resolved
                </span>
              </div>

              <div className="mt-2 space-y-1 text-[13px] leading-relaxed text-slate-600 dark:text-slate-400">
                <p className="line-through decoration-slate-400/70">{finding.description}</p>
                <p>
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Previous recommendation:{' '}
                  </span>
                  {finding.recommendedFix}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </section>
    );
  };

  return (
    <>
      {/* Revision Diff Summary & Diff Filter Bar */}
      {revisionDiff && (
        <div className="px-6 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/90 space-y-2 shrink-0">
          <div className="flex items-start justify-between gap-2 text-xs">
            <div className="flex items-start gap-2 min-w-0">
              <GitCompareArrows
                className="w-3.5 h-3.5 text-blue-700 dark:text-sky-400 mt-0.5 shrink-0"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                  Revision diff vs. {revisionDiff.previousFileName}
                </p>
                <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                  {revisionDiff.changedSheets.length === 0
                    ? `No sheets changed (${revisionDiff.unchangedSheets.length} skipped${revisionDiff.removedSheets.length > 0 ? `, ${revisionDiff.removedSheets.length} removed` : ''}).`
                    : `Re-checked ${revisionDiff.changedSheets.length} of ${revisionDiff.currentPageCount} ${revisionDiff.currentPageCount === 1 ? 'sheet' : 'sheets'} (${formatSheetList(revisionDiff.changedSheets)})${revisionDiff.unchangedSheets.length > 0 ? ` · Skipped ${formatSheetList(revisionDiff.unchangedSheets)}` : ''}${revisionDiff.removedSheets.length > 0 ? ` · Removed ${formatSheetList(revisionDiff.removedSheets)}` : ''}.`}
                </p>
              </div>
            </div>
          </div>

          <div
            className="flex flex-wrap items-center gap-1 p-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg border border-slate-200/80 dark:border-slate-700 w-fit"
            role="group"
            aria-label="Filter findings by revision status"
          >
            {(
              [
                {
                  id: 'ALL' as DiffFilter,
                  label: `All (${report.findings.length + revisionDiff.resolvedFindings.length})`,
                  accent: '',
                },
                {
                  id: 'new' as DiffFilter,
                  label: `New (${revisionDiff.newFindingIds.length})`,
                  accent: 'text-blue-700 dark:text-sky-400',
                },
                {
                  id: 'resolved' as DiffFilter,
                  label: `Resolved (${revisionDiff.resolvedFindings.length})`,
                  accent: 'text-emerald-700 dark:text-emerald-400',
                },
                {
                  id: 'unchanged' as DiffFilter,
                  label: `Unchanged (${revisionDiff.unchangedFindingIds.length})`,
                  accent: '',
                },
              ]
            ).map(({ id, label, accent }) => {
              const active = diffFilter === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setDiffFilter(id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 font-mono tabular-nums ${
                    active
                      ? `bg-white dark:bg-slate-700 shadow-xs ${accent || 'text-slate-900 dark:text-white'}`
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Priority Filter Bar & Search */}
      <div className="px-6 py-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2.5 shrink-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center p-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg border border-slate-200/80 dark:border-slate-700">
            {(['ALL', 'P0', 'P1', 'P2', 'P3'] as PriorityFilter[]).map((level) => {
              const active = priorityFilter === level;
              const count = counts[level];
              return (
                <button
                  key={level}
                  type="button"
                  onClick={() => setPriorityFilter(level)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 font-mono tabular-nums ${
                    active
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {level === 'ALL' ? `All (${count})` : `${level} (${count})`}
                </button>
              );
            })}
          </div>

          {counts.COST > 0 && (
            <button
              type="button"
              onClick={() => setCostImpactOnly((prev) => !prev)}
              aria-pressed={costImpactOnly}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 font-mono tabular-nums ${
                costImpactOnly
                  ? 'bg-slate-900 text-white border-slate-900 dark:bg-sky-500 dark:text-slate-950 dark:border-sky-500'
                  : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
              }`}
            >
              Cost impact ({counts.COST})
            </button>
          )}
        </div>

        {/* Live Filter Input */}
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter findings by view, zone, clause, or keyword..."
            aria-label="Filter findings"
            className="w-full h-8 pl-8 pr-8 text-xs text-slate-900 dark:text-slate-100 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear filter"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable P0–P3 Findings Stream */}
      <div className="flex-1 overflow-y-auto">
        {filteredFindings.length === 0 && filteredResolvedFindings.length === 0 ? (
          <>
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                {diffFilter === 'resolved'
                  ? 'No findings were resolved in this revision.'
                  : diffFilter === 'new'
                    ? 'No new findings introduced in this revision.'
                    : diffFilter === 'unchanged'
                      ? 'No unchanged findings from the previous revision.'
                      : report.findings.length === 0
                        ? 'No actionable issues identified.'
                        : 'No findings match the current filter.'}
              </p>
              {(priorityFilter !== 'ALL' || diffFilter !== 'ALL' || costImpactOnly || searchQuery) && (
                <button
                  type="button"
                  onClick={() => {
                    setPriorityFilter('ALL');
                    setDiffFilter('ALL');
                    setCostImpactOnly(false);
                    setSearchQuery('');
                  }}
                  className="mt-3 text-xs font-medium text-blue-700 dark:text-sky-400 hover:underline"
                >
                  Reset filters
                </button>
              )}
            </div>
            {diffFilter !== 'resolved' && renderSuppressedSection()}
          </>
        ) : diffFilter === 'resolved' ? (
          renderResolvedSection()
        ) : !showWeldingSection ? (
          <>
            {filteredFindings.length > 0 && renderPriorityList(filteredFindings, 'all')}
            {renderResolvedSection()}
            {renderSuppressedSection()}
          </>
        ) : (
          <div>
            {filteredFindings.length > 0 && (
              <>
                {/* Section 1: Base GD&T & Assembly Audit */}
                <div className="px-6 py-3 bg-slate-100/90 dark:bg-slate-800/90 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-slate-100">
                      GD&amp;T &amp; Assembly Audit
                    </h3>
                    <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                      {baseStandardTitle} · BOM &amp; balloon parity
                    </p>
                  </div>
                  <span className="text-xs font-mono tabular-nums font-semibold text-slate-600 dark:text-slate-300 shrink-0">
                    {gdtFindings.length} {gdtFindings.length === 1 ? 'finding' : 'findings'}
                  </span>
                </div>
                {renderPriorityList(gdtFindings, 'gdt')}

                {/* Section 2: Welding standard Audit */}
                <section
                  aria-label="Welding standard Audit"
                  className="border-t-2 border-slate-300 dark:border-slate-700"
                >
                  <div className="px-6 py-3 bg-blue-50/70 dark:bg-sky-950/50 border-b border-blue-200/80 dark:border-sky-800/70 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-slate-50">
                        Welding standard Audit
                      </h3>
                      {report.weldingStandard && (
                        <p className="text-[11px] font-mono text-blue-700 dark:text-sky-400 mt-0.5 truncate">
                          {report.weldingStandard}
                        </p>
                      )}
                    </div>
                    <span className="text-xs font-mono tabular-nums font-semibold text-blue-800 dark:text-sky-300 shrink-0">
                      {weldingFindings.length}{' '}
                      {weldingFindings.length === 1 ? 'finding' : 'findings'}
                    </span>
                  </div>
                  {renderPriorityList(weldingFindings, 'welding')}
                </section>
              </>
            )}
            {renderResolvedSection()}
            {renderSuppressedSection()}
          </div>
        )}
      </div>
    </>
  );
};
