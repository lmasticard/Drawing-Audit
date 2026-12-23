import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  CloudUpload,
  ExternalLink,
  FileText,
  Folder,
  LogOut,
  Moon,
  Plus,
  RefreshCw,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  BatchQueuePanel,
  type BatchAuditConfig,
  type BatchAuditItem,
} from './BatchQueuePanel';
import { GoogleSignInButton } from './GoogleSignInButton';
import type { User } from '../services/googleAuth';
import type { DriveFolder, DrivePdfFile } from '../services/googleDrive';
import {
  AUDIT_STANDARDS,
  AUDIT_STANDARD_OPTIONS,
  WELDING_STANDARDS,
  WELDING_STANDARD_OPTIONS,
  type AuditReasoningDepth,
  type AuditRunState,
  type AuditStandard,
  type WeldingStandard,
} from '../types/audit';
import { formatFileSize, formatModifiedDate } from '../utils/pdfHelpers';

export type UploadState =
  | { status: 'idle' }
  | { status: 'uploading'; fileName: string }
  | { status: 'uploaded'; driveFile: DrivePdfFile; folderName: string }
  | { status: 'error'; message: string };

export type InterfaceTheme = 'light' | 'dark';

interface DrawingUploadWorkspaceProps {
  theme: InterfaceTheme;
  onSetTheme: (theme: InterfaceTheme) => void;
  driveEnabled: boolean;
  driveSectionRef: React.RefObject<HTMLDivElement | null>;
  isDriveConnected: boolean;
  isSigningIn: boolean;
  googleUser: User | null;
  linkedFolder: DriveFolder | null;
  autoUploadToDrive: boolean;
  onSetAutoUploadToDrive: (enabled: boolean) => void;
  onGoogleSignIn: () => void;
  onGoogleLogout: () => void;
  onOpenFolderModal: () => void;
  selectedStandard: AuditStandard;
  onSetSelectedStandard: (standard: AuditStandard) => void;
  isAssembly: boolean;
  onSetIsAssembly: (isAssembly: boolean) => void;
  isWelded: boolean;
  onSetIsWelded: (isWelded: boolean) => void;
  weldingStandard: WeldingStandard | null;
  onSetWeldingStandard: (standard: WeldingStandard) => void;
  reasoningDepth: AuditReasoningDepth;
  onSetReasoningDepth: (depth: AuditReasoningDepth) => void;
  errorMessage: string | null;
  onDismissError: () => void;
  noticeMessage: string | null;
  onDismissNotice: () => void;
  isDragging: boolean;
  onDragEnter: (event: React.DragEvent<HTMLDivElement>) => void;
  onDragOver: (event: React.DragEvent<HTMLDivElement>) => void;
  onDragLeave: (event: React.DragEvent<HTMLDivElement>) => void;
  onDrop: (event: React.DragEvent<HTMLDivElement>) => void;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onFileInputChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  batchItems: BatchAuditItem[];
  currentAuditConfig: BatchAuditConfig;
  activeItem: BatchAuditItem | null;
  selectedFile: File | null;
  inspection: { pageCount: number; paperFormat: string } | null;
  isInspecting: boolean;
  auditState: AuditRunState;
  uploadState: UploadState;
  onOpenReview: (itemId?: string) => void;
  onRetryItem: (itemId: string) => void;
  onUploadRevision?: (itemId: string) => void;
  onRemoveItem: (itemId: string) => void;
  onTriggerFilePicker: (options?: { replace?: boolean }) => void;
  onStopBatch: () => void;
  onRerunAll: () => void;
  onClearFile: () => void;
  onInitiateDriveUpload: (file: File, folder: DriveFolder) => void;
  onLoadSample: () => void;
}

export const DrawingUploadWorkspace: React.FC<DrawingUploadWorkspaceProps> = ({
  theme,
  onSetTheme,
  driveEnabled,
  driveSectionRef,
  isDriveConnected,
  isSigningIn,
  googleUser,
  linkedFolder,
  autoUploadToDrive,
  onSetAutoUploadToDrive,
  onGoogleSignIn,
  onGoogleLogout,
  onOpenFolderModal,
  selectedStandard,
  onSetSelectedStandard,
  isAssembly,
  onSetIsAssembly,
  isWelded,
  onSetIsWelded,
  weldingStandard,
  onSetWeldingStandard,
  reasoningDepth,
  onSetReasoningDepth,
  errorMessage,
  onDismissError,
  noticeMessage,
  onDismissNotice,
  isDragging,
  onDragEnter,
  onDragOver,
  onDragLeave,
  onDrop,
  fileInputRef,
  onFileInputChange,
  batchItems,
  currentAuditConfig,
  activeItem,
  selectedFile,
  inspection,
  isInspecting,
  auditState,
  uploadState,
  onOpenReview,
  onRetryItem,
  onUploadRevision,
  onRemoveItem,
  onTriggerFilePicker,
  onStopBatch,
  onRerunAll,
  onClearFile,
  onInitiateDriveUpload,
  onLoadSample,
}) => {
  return (
    <main className="flex-1 w-full max-w-[920px] mx-auto px-8 py-10">
      <div className="flex flex-col justify-between bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-700/80 rounded-xl p-8 shadow-xl transition-colors duration-200">
        <div>
          {/* Clean Editorial Header + Light/Dark Interface Switch */}
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 mb-6">
            <div className="max-w-2xl">
              <h1 className="text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50 leading-tight [text-wrap:balance]">
                Upload and audit engineering drawings
              </h1>
              <p className="mt-2.5 text-[15px] leading-relaxed text-slate-600 dark:text-slate-300">
                Upload one or more manufacturing drawing PDFs to run an automated{' '}
                {selectedStandard} design review sequentially in the background
                {driveEnabled
                  ? ', inspect prioritized P0–P3 findings alongside the drawing preview, and sync files to your linked Google Drive folder.'
                  : ' and inspect prioritized P0–P3 findings alongside the interactive drawing preview.'}
              </p>
            </div>

            {/* Light / Dark Interface Switch */}
            <div
              role="radiogroup"
              aria-label="Interface theme"
              className="relative grid grid-cols-2 w-[164px] shrink-0 p-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg select-none self-start"
            >
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute top-1 bottom-1 left-1 w-[calc(50%-0.25rem)] rounded-md bg-slate-900 dark:bg-sky-500 shadow-xs transition-transform duration-200 ease-out ${
                  theme === 'dark' ? 'translate-x-full' : 'translate-x-0'
                }`}
              />
              <button
                type="button"
                role="radio"
                aria-checked={theme === 'light'}
                onClick={() => onSetTheme('light')}
                className={`relative z-10 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors duration-200 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
                  theme === 'light'
                    ? 'text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Sun className="w-3.5 h-3.5" />
                <span>Light</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={theme === 'dark'}
                onClick={() => onSetTheme('dark')}
                className={`relative z-10 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors duration-200 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
                  theme === 'dark'
                    ? 'text-slate-950'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
                <span>Dark</span>
              </button>
            </div>
          </div>

          {/* Google Drive Folder Destination Bar (shown when Drive sync is enabled) */}
          {driveEnabled && (
            <div
              ref={driveSectionRef}
              className="mb-6 py-4 border-y border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
            >
              {!isDriveConnected ? (
                <>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Google Drive destination
                      </span>
                      {linkedFolder?.webViewLink && (
                        <a
                          href={linkedFolder.webViewLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 dark:text-sky-400 hover:underline whitespace-nowrap"
                        >
                          <span>Open linked folder</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {linkedFolder
                        ? `Sign in with Google to upload engineering drawings directly to "${linkedFolder.name}".`
                        : 'Sign in with Google to choose a Drive folder for uploaded engineering drawings.'}
                    </p>
                  </div>
                  <GoogleSignInButton onClick={onGoogleSignIn} loading={isSigningIn} />
                </>
              ) : (
                <>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span>Google Drive</span>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{googleUser?.email}</span>
                    </div>
                    {linkedFolder ? (
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                        <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100 min-w-0">
                          <Folder className="w-4 h-4 text-blue-700 dark:text-sky-400 shrink-0" />
                          <span className="truncate max-w-[260px]" title={linkedFolder.name}>
                            {linkedFolder.name}
                          </span>
                        </div>
                        {linkedFolder.webViewLink && (
                          <a
                            href={linkedFolder.webViewLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 dark:text-sky-400 hover:underline whitespace-nowrap"
                          >
                            <span>Open in Drive</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                        <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={autoUploadToDrive}
                            onChange={(e) => onSetAutoUploadToDrive(e.target.checked)}
                            className="rounded border-slate-300 dark:border-slate-600 text-blue-700 focus:ring-blue-600"
                          />
                          <span>Auto-upload on select</span>
                        </label>
                      </div>
                    ) : (
                      <div className="mt-1 text-sm text-slate-700 dark:text-slate-300">
                        No destination folder linked yet.
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={onOpenFolderModal}
                      className="px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 hover:border-slate-300 dark:hover:border-slate-600 rounded-lg transition-colors whitespace-nowrap shrink-0"
                    >
                      {linkedFolder ? 'Change Folder' : 'Choose Folder'}
                    </button>
                    <button
                      type="button"
                      onClick={onGoogleLogout}
                      title="Sign out of Google Drive"
                      aria-label="Sign out of Google Drive"
                      className="p-2 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors shrink-0"
                    >
                      <LogOut className="w-4 h-4" />
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Audit Standard Horizontal Slider Selector */}
          <div className="mb-6 pb-5 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="min-w-0">
              <span
                id="audit-standard-label"
                className="text-sm font-semibold text-slate-900 dark:text-slate-100"
              >
                Audit standard
              </span>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                {AUDIT_STANDARDS[selectedStandard].ruleCount} rules ·{' '}
                {AUDIT_STANDARDS[selectedStandard].rulebookFile}
              </p>
            </div>

            <div
              role="radiogroup"
              aria-labelledby="audit-standard-label"
              className="relative grid grid-cols-2 w-full sm:w-[340px] shrink-0 p-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg select-none"
            >
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute top-1 bottom-1 left-1 w-[calc(50%-0.25rem)] rounded-md bg-slate-900 dark:bg-sky-500 shadow-xs transition-transform duration-200 ease-out ${
                  selectedStandard === 'ISO 1101:2017' ? 'translate-x-full' : 'translate-x-0'
                }`}
              />
              {AUDIT_STANDARD_OPTIONS.map((standard) => {
                const isSelected = selectedStandard === standard;
                return (
                  <button
                    key={standard}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    onClick={() => onSetSelectedStandard(standard)}
                    className={`relative z-10 px-3 py-2 text-xs font-semibold rounded-md transition-colors duration-200 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
                      isSelected
                        ? 'text-white dark:text-slate-950'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {standard}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Cascading Assembly & Welding Audit Configuration */}
          <div className="mb-6 pb-5 border-b border-slate-200 dark:border-slate-800 space-y-4">
            {/* Step 1 — Assembly Check (Always Visible) */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-mono font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
                    Step 1
                  </span>
                  <span
                    id="assembly-drawing-label"
                    className="text-sm font-semibold text-slate-900 dark:text-slate-100"
                  >
                    Assembly Check
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Does the uploaded drawing represent an assembly?
                </p>
              </div>

              <div
                role="radiogroup"
                aria-labelledby="assembly-drawing-label"
                className="relative grid grid-cols-2 w-full sm:w-[164px] shrink-0 p-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg select-none"
              >
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute top-1 bottom-1 left-1 w-[calc(50%-0.25rem)] rounded-md bg-slate-900 dark:bg-sky-500 shadow-xs transition-transform duration-200 ease-out ${
                    isAssembly ? 'translate-x-0' : 'translate-x-full'
                  }`}
                />
                <button
                  type="button"
                  role="radio"
                  aria-checked={isAssembly}
                  onClick={() => onSetIsAssembly(true)}
                  className={`relative z-10 px-3 py-2 text-xs font-semibold rounded-md transition-colors duration-200 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
                    isAssembly
                      ? 'text-white dark:text-slate-950'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  Yes
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={!isAssembly}
                  onClick={() => onSetIsAssembly(false)}
                  className={`relative z-10 px-3 py-2 text-xs font-semibold rounded-md transition-colors duration-200 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
                    !isAssembly
                      ? 'text-white dark:text-slate-950'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  No
                </button>
              </div>
            </div>

            {/* Step 2 — Welded Assembly Check (Visible ONLY IF Assembly == Yes) */}
            {isAssembly && (
              <div className="pl-4 border-l-2 border-slate-200 dark:border-slate-700 space-y-4 pt-1">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
                        Step 2
                      </span>
                      <span
                        id="welded-assembly-label"
                        className="text-sm font-semibold text-slate-900 dark:text-slate-100"
                      >
                        Welded Assembly Check
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Is the assembly welded?
                    </p>
                    {!isWelded && (
                      <p className="text-xs text-blue-700 dark:text-sky-400 mt-1 font-mono">
                        Active: {selectedStandard} + BOM check
                      </p>
                    )}
                  </div>

                  <div
                    role="radiogroup"
                    aria-labelledby="welded-assembly-label"
                    className="relative grid grid-cols-2 w-full sm:w-[164px] shrink-0 p-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg select-none"
                  >
                    <span
                      aria-hidden="true"
                      className={`pointer-events-none absolute top-1 bottom-1 left-1 w-[calc(50%-0.25rem)] rounded-md bg-slate-900 dark:bg-sky-500 shadow-xs transition-transform duration-200 ease-out ${
                        isWelded ? 'translate-x-0' : 'translate-x-full'
                      }`}
                    />
                    <button
                      type="button"
                      role="radio"
                      aria-checked={isWelded}
                      onClick={() => onSetIsWelded(true)}
                      className={`relative z-10 px-3 py-2 text-xs font-semibold rounded-md transition-colors duration-200 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
                        isWelded
                          ? 'text-white dark:text-slate-950'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      Yes
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={!isWelded}
                      onClick={() => onSetIsWelded(false)}
                      className={`relative z-10 px-3 py-2 text-xs font-semibold rounded-md transition-colors duration-200 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
                        !isWelded
                          ? 'text-white dark:text-slate-950'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      No
                    </button>
                  </div>
                </div>

                {/* Step 3 — Welding Standard Check (Visible ONLY IF Assembly == Yes AND Welded == Yes) */}
                {isWelded && weldingStandard && (
                  <div className="pl-4 border-l-2 border-blue-200 dark:border-sky-800/80 pt-1">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-mono font-semibold uppercase tracking-wide text-blue-700 dark:text-sky-400">
                            Step 3
                          </span>
                          <span
                            id="welding-standard-label"
                            className="text-sm font-semibold text-slate-900 dark:text-slate-100"
                          >
                            Welding Standard Check
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          Does the drawing use AWS or ISO welding representation?
                        </p>
                        <p className="text-xs text-blue-700 dark:text-sky-400 mt-1 font-mono tabular-nums">
                          + {WELDING_STANDARDS[weldingStandard].ruleCount} rules ·{' '}
                          {WELDING_STANDARDS[weldingStandard].rulebookFile}
                        </p>
                      </div>

                      <div
                        role="radiogroup"
                        aria-labelledby="welding-standard-label"
                        className="relative grid grid-cols-2 w-full sm:w-[300px] shrink-0 p-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg select-none"
                      >
                        <span
                          aria-hidden="true"
                          className={`pointer-events-none absolute top-1 bottom-1 left-1 w-[calc(50%-0.25rem)] rounded-md bg-slate-900 dark:bg-sky-500 shadow-xs transition-transform duration-200 ease-out ${
                            weldingStandard === 'ISO 2553:2019'
                              ? 'translate-x-full'
                              : 'translate-x-0'
                          }`}
                        />
                        {WELDING_STANDARD_OPTIONS.map((std) => {
                          const isSelected = weldingStandard === std;
                          return (
                            <button
                              key={std}
                              type="button"
                              role="radio"
                              aria-checked={isSelected}
                              onClick={() => onSetWeldingStandard(std)}
                              className={`relative z-10 px-3 py-2 text-xs font-semibold rounded-md transition-colors duration-200 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
                                isSelected
                                  ? 'text-white dark:text-slate-950'
                                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                              }`}
                            >
                              {std}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Analysis Depth Selector */}
          <div className="mb-6 pb-5 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="min-w-0">
              <span
                id="analysis-depth-label"
                className="text-sm font-semibold text-slate-900 dark:text-slate-100"
              >
                Analysis depth
              </span>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Standard (default) uses balanced reasoning; Deep uses maximum reasoning depth.
              </p>
            </div>

            <div
              role="radiogroup"
              aria-labelledby="analysis-depth-label"
              className="relative grid grid-cols-2 w-full sm:w-[240px] shrink-0 p-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg select-none"
            >
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute top-1 bottom-1 left-1 w-[calc(50%-0.25rem)] rounded-md bg-slate-900 dark:bg-sky-500 shadow-xs transition-transform duration-200 ease-out ${
                  reasoningDepth === 'deep' ? 'translate-x-full' : 'translate-x-0'
                }`}
              />
              <button
                type="button"
                role="radio"
                aria-checked={reasoningDepth === 'standard'}
                onClick={() => onSetReasoningDepth('standard')}
                className={`relative z-10 px-3 py-2 text-xs font-semibold rounded-md transition-colors duration-200 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
                  reasoningDepth === 'standard'
                    ? 'text-white dark:text-slate-950'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                Standard
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={reasoningDepth === 'deep'}
                onClick={() => onSetReasoningDepth('deep')}
                className={`relative z-10 px-3 py-2 text-xs font-semibold rounded-md transition-colors duration-200 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
                  reasoningDepth === 'deep'
                    ? 'text-white dark:text-slate-950'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                Deep
              </button>
            </div>
          </div>

          {/* Inline Error Message (Non-Hue-Only State Signaling) */}
          {errorMessage && (
            <div
              role="alert"
              className="mb-6 flex items-start justify-between gap-4 px-4 py-3.5 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900/60 rounded-lg text-sm text-red-800 dark:text-red-300"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-red-700 dark:text-red-400 mt-0.5 shrink-0" />
                <span>{errorMessage}</span>
              </div>
              <button
                type="button"
                onClick={onDismissError}
                aria-label="Dismiss error"
                className="text-red-600 dark:text-red-400 hover:text-red-900 dark:hover:text-red-200 p-0.5 rounded shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Gentle Inline Notice */}
          {noticeMessage && !errorMessage && (
            <div
              role="status"
              className="mb-6 flex items-center justify-between gap-4 px-4 py-3 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-700 dark:text-slate-200"
            >
              <span>{noticeMessage}</span>
              <button
                type="button"
                onClick={onDismissNotice}
                aria-label="Dismiss notice"
                className="text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 p-0.5 rounded shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Primary File Upload Area (Dominant Focal Anchor) */}
          <div
            onDragEnter={onDragEnter}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            className={`rounded-lg border-2 border-dashed transition-colors duration-150 px-8 py-12 flex flex-col items-center justify-center text-center min-h-[280px] ${
              isDragging
                ? 'border-blue-600 dark:border-sky-400 bg-blue-50/50 dark:bg-sky-950/30'
                : 'border-slate-300 dark:border-slate-700 bg-[#FAFBFD] dark:bg-slate-950/50 hover:border-slate-400 dark:hover:border-slate-500'
            }`}
          >
            <div
              className={`w-12 h-12 rounded-lg flex items-center justify-center mb-5 transition-colors duration-150 ${
                isDragging
                  ? 'bg-blue-700 dark:bg-sky-500 text-white dark:text-slate-950'
                  : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
              }`}
            >
              <Upload className="w-5 h-5" />
            </div>

            <label
              htmlFor="pdf-file-input"
              className="text-base font-semibold text-slate-900 dark:text-slate-100 cursor-pointer"
            >
              {isDragging
                ? 'Release to queue PDF drawings'
                : 'Drop one or more Engineering Drawings here, or choose from your computer'}
            </label>

            <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
              Accepts single or multiple .pdf documents (audited sequentially){' '}
              <span aria-hidden="true">·</span>{' '}
              {isDriveConnected && linkedFolder
                ? autoUploadToDrive
                  ? `Uploads directly to "${linkedFolder.name}"`
                  : `Linked to "${linkedFolder.name}"`
                : 'Rendered locally on your machine'}
            </p>

            {/* Standard HTML File Input for Single or Multiple PDF Files */}
            <div className="mt-7 w-full max-w-md">
              <input
                ref={fileInputRef}
                id="pdf-file-input"
                name="pdfFile"
                type="file"
                accept=".pdf,application/pdf"
                multiple
                onChange={onFileInputChange}
                aria-describedby="pdf-upload-hint"
                className="block w-full text-sm text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-1.5 cursor-pointer
                  file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0
                  file:text-sm file:font-medium file:bg-slate-900 file:text-white
                  dark:file:bg-sky-500 dark:file:text-slate-950
                  hover:file:bg-slate-800 dark:hover:file:bg-sky-400 file:transition-colors file:cursor-pointer
                  focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              />
              <p id="pdf-upload-hint" className="sr-only">
                Select one or more PDF files from your computer to audit sequentially in the
                background and preview findings.
              </p>
            </div>
          </div>

          {/* Batch Queue Panel (when 2+ drawings are loaded) OR Single Selected File Summary */}
          {batchItems.length > 1 ? (
            <BatchQueuePanel
              items={batchItems}
              currentConfig={currentAuditConfig}
              isDriveConnected={isDriveConnected}
              hasLinkedFolder={Boolean(linkedFolder)}
              onOpenReview={(itemId) => onOpenReview(itemId)}
              onRetryItem={onRetryItem}
              onUploadRevision={onUploadRevision}
              onRemoveItem={onRemoveItem}
              onAddMorePdfs={() => onTriggerFilePicker()}
              onStopBatch={onStopBatch}
              onRerunAll={onRerunAll}
              onClearAll={onClearFile}
              onUploadItemToDrive={(item) => {
                if (linkedFolder) {
                  onInitiateDriveUpload(item.file, linkedFolder);
                }
              }}
            />
          ) : selectedFile && activeItem ? (
            <div aria-live="polite" className="mt-6 pt-6 border-t border-slate-200 dark:border-slate-800">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-5">
                <div className="flex items-start gap-3.5 min-w-0">
                  <div className="w-10 h-10 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0 mt-0.5">
                    <FileText className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-0.5">
                      Selected PDF File
                    </div>
                    <p
                      data-testid="selected-filename"
                      className="text-base font-semibold text-slate-900 dark:text-slate-100 truncate"
                      title={selectedFile.name}
                    >
                      {selectedFile.name}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      <span>{formatFileSize(selectedFile.size)}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {isInspecting
                          ? 'Reading pages...'
                          : inspection
                            ? `${inspection.pageCount} ${inspection.pageCount === 1 ? 'page' : 'pages'}`
                            : 'PDF Document'}
                      </span>
                      {inspection && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{inspection.paperFormat}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>Modified {formatModifiedDate(selectedFile.lastModified)}</span>
                    </div>
                  </div>
                </div>

                {/* Actions: Open Review button appears once a file is chosen */}
                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  <button
                    type="button"
                    onClick={() => onOpenReview()}
                    className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900"
                  >
                    <ClipboardCheck className="w-4 h-4" />
                    <span>
                      {auditState.status === 'analyzing'
                        ? 'View Analysis'
                        : auditState.status === 'complete'
                          ? 'Open Review'
                          : 'Review Drawing'}
                    </span>
                  </button>

                  {isDriveConnected && linkedFolder && uploadState.status !== 'uploaded' && (
                    <button
                      type="button"
                      disabled={uploadState.status === 'uploading'}
                      onClick={() => onInitiateDriveUpload(selectedFile, linkedFolder)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-sm font-medium text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                    >
                      <CloudUpload className="w-4 h-4" />
                      <span>
                        {uploadState.status === 'uploading' ? 'Uploading...' : 'Save to Drive'}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => onTriggerFilePicker()}
                    title="Add more PDFs to start a batch audit"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add PDFs</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onTriggerFilePicker({ replace: true })}
                    title="Choose a different PDF"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Replace</span>
                  </button>

                  <button
                    type="button"
                    onClick={onClearFile}
                    aria-label="Remove selected file"
                    title="Remove selected file"
                    className="p-2.5 text-slate-500 dark:text-slate-400 hover:text-red-700 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Google Drive Upload Status Feedback */}
              {uploadState.status === 'uploading' && (
                <div className="mt-4 pt-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                  <div className="w-3.5 h-3.5 border-2 border-slate-300 dark:border-slate-700 border-t-blue-700 dark:border-t-sky-400 rounded-full animate-spin shrink-0" />
                  <span>
                    Uploading{' '}
                    <span className="font-medium text-slate-900 dark:text-slate-100">
                      {uploadState.fileName}
                    </span>{' '}
                    to{' '}
                    <span className="font-medium text-slate-900 dark:text-slate-100">
                      {linkedFolder?.name}
                    </span>
                    ...
                  </span>
                </div>
              )}

              {uploadState.status === 'uploaded' && (
                <div className="mt-4 pt-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-4 text-xs">
                  <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>
                      Saved in Google Drive folder{' '}
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {uploadState.folderName}
                      </span>
                    </span>
                  </div>
                  {uploadState.driveFile.webViewLink && (
                    <a
                      href={uploadState.driveFile.webViewLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-blue-700 dark:text-sky-400 hover:underline whitespace-nowrap shrink-0"
                    >
                      <span>View in Drive</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              )}

              {uploadState.status === 'error' && (
                <div className="mt-4 pt-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-4 text-xs text-red-700 dark:text-red-400">
                  <div className="flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{uploadState.message}</span>
                  </div>
                  {linkedFolder && (
                    <button
                      type="button"
                      onClick={() => onInitiateDriveUpload(selectedFile, linkedFolder)}
                      className="font-medium text-red-800 dark:text-red-300 hover:underline whitespace-nowrap shrink-0"
                    >
                      Retry upload
                    </button>
                  )}
                </div>
              )}

              {/* Design Review Progress Row (when returning to Upload page mid-audit) */}
              {auditState.status === 'analyzing' && (
                <div className="mt-4 pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-3.5 h-3.5 border-2 border-slate-300 dark:border-slate-700 border-t-blue-700 dark:border-t-sky-400 rounded-full animate-spin shrink-0" />
                      <span className="font-medium text-slate-800 dark:text-slate-100 truncate">
                        {auditState.progress.statusText}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 font-mono tabular-nums shrink-0">
                      <span className="text-slate-500 dark:text-slate-400">
                        {auditState.progress.processedPages} / {auditState.progress.totalPages}{' '}
                        {auditState.progress.totalPages === 1 ? 'sheet' : 'sheets'}
                      </span>
                      <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-semibold text-blue-700 dark:text-sky-400">
                        {auditState.progress.percent}%
                      </span>
                    </div>
                  </div>
                  <div
                    role="progressbar"
                    aria-label="Drawing analysis progress"
                    aria-valuenow={auditState.progress.percent}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"
                  >
                    <div
                      className="h-full rounded-full bg-blue-700 dark:bg-sky-400 transition-[width] duration-300 ease-out"
                      style={{ width: `${Math.max(2, Math.min(100, auditState.progress.percent))}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Design Review Summary Status Row (when returning to Upload page) */}
              {auditState.status === 'complete' && (
                <div className="mt-4 pt-3.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4 text-xs">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                    <span className="font-sans font-medium text-slate-900 dark:text-slate-100">
                      {auditState.report.rulebookVersion} review ready
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="text-red-700 dark:text-red-400 font-semibold">
                      P0 {auditState.report.findings.filter((f) => f.priority === 'P0').length}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="text-orange-700 dark:text-orange-400 font-semibold">
                      P1 {auditState.report.findings.filter((f) => f.priority === 'P1').length}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="text-amber-700 dark:text-amber-400 font-semibold">
                      P2 {auditState.report.findings.filter((f) => f.priority === 'P2').length}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="text-slate-600 dark:text-slate-300 font-semibold">
                      P3 {auditState.report.findings.filter((f) => f.priority === 'P3').length}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {(() => {
                      const expectedVersion =
                        isAssembly && isWelded && weldingStandard
                          ? `${selectedStandard} + ${weldingStandard}`
                          : isAssembly
                            ? `${selectedStandard} (Assembly)`
                            : selectedStandard;
                      if (auditState.report.rulebookVersion === expectedVersion) {
                        return null;
                      }
                      return (
                        <button
                          type="button"
                          onClick={() => {
                            onOpenReview(activeItem.id);
                            onRetryItem(activeItem.id);
                          }}
                          className="font-medium text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white underline underline-offset-2 whitespace-nowrap"
                        >
                          Re-run with {expectedVersion}
                        </button>
                      );
                    })()}
                    {onUploadRevision && (
                      <button
                        type="button"
                        onClick={() => onUploadRevision(activeItem.id)}
                        className="font-medium text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white underline underline-offset-2 whitespace-nowrap"
                      >
                        Upload Revision
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenReview()}
                      className="font-medium text-blue-700 dark:text-sky-400 hover:underline whitespace-nowrap"
                    >
                      View P0–P3 findings
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="mt-6 pt-5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-4 text-sm text-slate-500 dark:text-slate-400">
              <span>No file selected yet.</span>
              <button
                type="button"
                onClick={onLoadSample}
                className="font-medium text-slate-700 dark:text-slate-300 hover:text-blue-700 dark:hover:text-sky-400 underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded"
              >
                Load a sample engineering drawing to test review
              </button>
            </div>
          )}
        </div>

        {/* Quiet Desktop Footnote Strip */}
        <div className="mt-8 pt-5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <span>
            {isDriveConnected && linkedFolder
              ? `Connected to Google Drive · Destination: ${linkedFolder.name}`
              : 'Local PDF preview · Optional Google Drive folder sync'}
          </span>
          <span>
            Press <kbd className="font-mono text-slate-700 dark:text-slate-300">Esc</kbd> inside
            preview to return here
          </span>
        </div>
      </div>
    </main>
  );
};
