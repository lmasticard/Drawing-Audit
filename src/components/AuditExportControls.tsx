import React, { useState } from 'react';
import {
  BookmarkCheck,
  BookmarkPlus,
  Check,
  Copy,
  Download,
  FileDown,
  FileJson,
} from 'lucide-react';
import {
  getExecutiveVerdict,
  getFindingDecisionCounts,
  type DrawingAuditReport,
} from '../types/audit';
import { exportAuditReportToPdf } from '../utils/exportAuditPdf';

export type BenchmarkSaveState =
  | { status: 'idle' }
  | { status: 'saving' }
  | { status: 'saved'; savedId: string; totalBenchmarks?: number }
  | { status: 'error'; message: string };

async function copyTextToClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Fallback textarea copy if clipboard API is restricted in iframe
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
  }
}

interface AuditExportControlsProps {
  report: DrawingAuditReport;
  fileName: string;
  benchmarkSaveState?: BenchmarkSaveState;
  onSaveToBenchmark?: () => void;
}

export const AuditExportControls: React.FC<AuditExportControlsProps> = ({
  report,
  fileName,
  benchmarkSaveState = { status: 'idle' },
  onSaveToBenchmark,
}) => {
  const [copied, setCopied] = useState<boolean>(false);

  const handleCopyMarkdown = async () => {
    await copyTextToClipboard(report.markdown);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const handleDownloadMarkdown = () => {
    const baseName = fileName.replace(/\.pdf$/i, '');
    const blob = new Blob([report.markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${baseName}_design_review.md`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleDownloadJson = () => {
    const baseName = fileName.replace(/\.pdf$/i, '');
    const exportPayload = {
      fileName,
      verdict: getExecutiveVerdict(report.findings),
      decisionCounts: getFindingDecisionCounts(report.findings),
      ...report,
    };
    const blob = new Blob([`${JSON.stringify(exportPayload, null, 2)}\n`], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${baseName}_design_review.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleExportPdf = () => {
    exportAuditReportToPdf(report, fileName);
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
      {onSaveToBenchmark && (
        <button
          type="button"
          onClick={onSaveToBenchmark}
          disabled={benchmarkSaveState.status === 'saving'}
          title={
            benchmarkSaveState.status === 'error'
              ? benchmarkSaveState.message
              : 'Save this reviewed drawing and finding decisions to the benchmark set'
          }
          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-60 ${
            benchmarkSaveState.status === 'saved'
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800'
              : benchmarkSaveState.status === 'error'
                ? 'bg-red-50 text-red-800 border-red-200 hover:bg-red-100 dark:bg-red-950/60 dark:text-red-300 dark:border-red-800'
                : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
          }`}
        >
          {benchmarkSaveState.status === 'saved' ? (
            <BookmarkCheck className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
          ) : (
            <BookmarkPlus className="w-3.5 h-3.5" />
          )}
          <span>
            {benchmarkSaveState.status === 'saving'
              ? 'Saving...'
              : benchmarkSaveState.status === 'saved'
                ? typeof benchmarkSaveState.totalBenchmarks === 'number'
                  ? `Saved to Benchmark (${benchmarkSaveState.totalBenchmarks})`
                  : 'Saved to Benchmark'
                : benchmarkSaveState.status === 'error'
                  ? 'Retry Benchmark Save'
                  : 'Save to Benchmark'}
          </span>
        </button>
      )}

      <button
        type="button"
        onClick={handleExportPdf}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400 rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
      >
        <FileDown className="w-3.5 h-3.5" />
        <span>Export as PDF</span>
      </button>

      <button
        type="button"
        onClick={() => void handleCopyMarkdown()}
        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
      >
        {copied ? (
          <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
        ) : (
          <Copy className="w-3.5 h-3.5" />
        )}
        <span>{copied ? 'Copied' : 'Copy MD'}</span>
      </button>

      <button
        type="button"
        onClick={handleDownloadMarkdown}
        title="Download Markdown report (.md)"
        aria-label="Download Markdown report"
        className="p-1.5 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
      >
        <Download className="w-3.5 h-3.5" />
      </button>

      <button
        type="button"
        onClick={handleDownloadJson}
        title="Download JSON report (.json)"
        aria-label="Download JSON report"
        className="p-1.5 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
      >
        <FileJson className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};

interface AuditMarkdownExportViewProps {
  markdown: string;
}

export const AuditMarkdownExportView: React.FC<AuditMarkdownExportViewProps> = ({ markdown }) => {
  const [copied, setCopied] = useState<boolean>(false);

  const handleCopy = async () => {
    await copyTextToClipboard(markdown);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="px-6 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400 shrink-0">
        <span>Formatted for direct copy-paste into Google Docs</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="font-medium text-blue-700 dark:text-sky-400 hover:underline whitespace-nowrap shrink-0"
        >
          {copied ? 'Copied to clipboard' : 'Copy all Markdown'}
        </button>
      </div>
      <pre className="flex-1 overflow-auto p-6 text-xs font-mono leading-relaxed text-slate-800 dark:text-slate-200 bg-[#FAFBFD] dark:bg-slate-950 whitespace-pre-wrap break-words select-all">
        {markdown}
      </pre>
    </div>
  );
};
