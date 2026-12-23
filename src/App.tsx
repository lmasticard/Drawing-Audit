/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type BenchmarkSaveState } from './components/AuditExportControls';
import {
  type BatchAuditConfig,
  type BatchAuditItem,
} from './components/BatchQueuePanel';
import { ConfirmActionModal } from './components/ConfirmActionModal';
import {
  DrawingUploadWorkspace,
  type InterfaceTheme,
  type UploadState,
} from './components/DrawingUploadWorkspace';
import { DriveFolderModal } from './components/DriveFolderModal';
import { PdfPreviewWorkspace } from './components/PdfPreviewWorkspace';
import {
  AccessKeyRequiredError,
  analyzeDrawingPdf,
  getStoredAccessKey,
  setStoredAccessKey,
} from './services/drawingAudit';
import {
  clearCachedToken,
  getAccessToken,
  googleSignIn,
  initAuth,
  isGoogleDriveEnabled,
  logout,
  type User,
} from './services/googleAuth';
import {
  DriveAuthExpiredError,
  findExistingPdfInFolder,
  getDriveFolderById,
  uploadPdfToFolder,
  type DriveFolder,
  type DrivePdfFile,
} from './services/googleDrive';
import {
  applyFindingDecisionsToReport,
  extractFindingDecisionsMap,
  loadFirestoreFindingDecisions,
  loadLocalFindingDecisions,
  saveFirestoreFindingDecisions,
  saveLocalFindingDecisions,
  saveReviewedDrawingToBenchmark,
  updateFindingDecisionInReport,
} from './services/reviewPersistence';
import {
  type AuditReasoningDepth,
  type AuditRunState,
  type AuditStandard,
  type FindingReviewDecision,
  type WeldingStandard,
} from './types/audit';
import {
  createSamplePdfFile,
  inspectPdfFile,
  isPdfFile,
} from './utils/pdfHelpers';

const LINKED_FOLDER_STORAGE_KEY = 'folio_linked_drive_folder_v2';
const AUDIT_STANDARD_STORAGE_KEY = 'drawing_audit_standard_v1';
const ASSEMBLY_MODE_STORAGE_KEY = 'drawing_audit_is_assembly_v1';
const WELDED_ASSEMBLY_STORAGE_KEY = 'drawing_audit_is_welded_v1';
const WELDING_STANDARD_STORAGE_KEY = 'drawing_audit_welding_standard_v1';
const REASONING_DEPTH_STORAGE_KEY = 'drawing_audit_reasoning_depth_v1';
const THEME_STORAGE_KEY = 'drawing_audit_theme_v1';

function loadSavedReasoningDepth(): AuditReasoningDepth {
  try {
    const raw = window.localStorage.getItem(REASONING_DEPTH_STORAGE_KEY);
    if (raw === 'deep' || raw === 'standard') {
      return raw;
    }
  } catch {
    // Ignore storage read errors
  }
  return 'standard';
}

function loadSavedTheme(): InterfaceTheme {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'dark' || raw === 'light') {
      return raw;
    }
  } catch {
    // Ignore storage read errors
  }
  return 'light';
}

function loadSavedStandard(): AuditStandard {
  try {
    const raw = window.localStorage.getItem(AUDIT_STANDARD_STORAGE_KEY);
    if (raw === 'ISO 1101:2017' || raw === 'ASME Y14.5-2018') {
      return raw;
    }
  } catch {
    // Ignore storage read errors
  }
  return 'ASME Y14.5-2018';
}

function loadSavedAssemblyConfig(): {
  isAssembly: boolean;
  isWelded: boolean;
  weldingStandard: WeldingStandard | null;
} {
  try {
    const isAssembly = window.localStorage.getItem(ASSEMBLY_MODE_STORAGE_KEY) === 'true';
    if (!isAssembly) {
      return { isAssembly: false, isWelded: false, weldingStandard: null };
    }
    const isWelded = window.localStorage.getItem(WELDED_ASSEMBLY_STORAGE_KEY) === 'true';
    if (!isWelded) {
      return { isAssembly: true, isWelded: false, weldingStandard: null };
    }
    const rawWeld = window.localStorage.getItem(WELDING_STANDARD_STORAGE_KEY);
    const weldingStandard: WeldingStandard =
      rawWeld === 'ISO 2553:2019' || rawWeld === 'AWS A2.4:2007'
        ? rawWeld
        : 'AWS A2.4:2007';
    return { isAssembly: true, isWelded: true, weldingStandard };
  } catch {
    // Ignore storage read errors
  }
  return { isAssembly: false, isWelded: false, weldingStandard: null };
}

const DRIVE_ENABLED = isGoogleDriveEnabled();

function resolveDefaultDriveFolder(): DriveFolder | null {
  if (!DRIVE_ENABLED) {
    return null;
  }

  const configuredId = import.meta.env.VITE_DEFAULT_DRIVE_FOLDER_ID;
  if (typeof configuredId === 'string') {
    const trimmedId = configuredId.trim();
    if (!trimmedId) {
      return null;
    }
    const configuredName = import.meta.env.VITE_DEFAULT_DRIVE_FOLDER_NAME?.trim();
    return {
      id: trimmedId,
      name: configuredName || 'Linked Google Drive Folder',
      webViewLink: `https://drive.google.com/drive/folders/${encodeURIComponent(trimmedId)}`,
    };
  }

  return {
    id: '1aiNBaSnOvfwFXfDwbChcqfNF2ESe721V',
    name: 'Linked Google Drive Folder',
    webViewLink: 'https://drive.google.com/drive/folders/1aiNBaSnOvfwFXfDwbChcqfNF2ESe721V',
  };
}

const DEFAULT_DRIVE_FOLDER: DriveFolder | null = resolveDefaultDriveFolder();

function loadSavedFolder(): DriveFolder | null {
  if (!DRIVE_ENABLED) {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(LINKED_FOLDER_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DriveFolder>;
      if (parsed && typeof parsed.id === 'string' && typeof parsed.name === 'string') {
        return {
          id: parsed.id,
          name: parsed.name,
          webViewLink: typeof parsed.webViewLink === 'string' ? parsed.webViewLink : undefined,
        };
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return DEFAULT_DRIVE_FOLDER;
}

function syncQueuedPositions(items: BatchAuditItem[]): BatchAuditItem[] {
  const totalInBatch = items.length;
  return items.map((item, idx) => {
    if (item.status === 'queued' && item.auditState.status === 'queued') {
      if (
        item.auditState.queuePosition === idx + 1 &&
        item.auditState.totalInBatch === totalInBatch
      ) {
        return item;
      }
      return {
        ...item,
        auditState: {
          ...item.auditState,
          queuePosition: idx + 1,
          totalInBatch,
        },
      };
    }
    return item;
  });
}

export default function App() {
  const [batchItems, setBatchItems] = useState<BatchAuditItem[]>([]);
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [isPreviewOpen, setIsPreviewOpen] = useState<boolean>(false);
  const [theme, setTheme] = useState<InterfaceTheme>(() => loadSavedTheme());
  const [selectedStandard, setSelectedStandard] = useState<AuditStandard>(() =>
    loadSavedStandard(),
  );
  const [initialAssemblyConfig] = useState(() => loadSavedAssemblyConfig());
  const [isAssembly, setIsAssembly] = useState<boolean>(initialAssemblyConfig.isAssembly);
  const [isWelded, setIsWelded] = useState<boolean>(initialAssemblyConfig.isWelded);
  const [weldingStandard, setWeldingStandard] = useState<WeldingStandard | null>(
    initialAssemblyConfig.weldingStandard,
  );
  const [reasoningDepth, setReasoningDepth] = useState<AuditReasoningDepth>(() =>
    loadSavedReasoningDepth(),
  );

  // Dev-only mock/replay toggle (completely disabled and stripped in production builds)
  const [devMockReplay, setDevMockReplay] = useState<boolean>(() => {
    if (!import.meta.env.DEV) return false;
    try {
      return window.localStorage.getItem('drawing_audit_dev_mock_replay') === 'true';
    } catch {
      return false;
    }
  });
  const devMockReplayRef = useRef<boolean>(devMockReplay);
  devMockReplayRef.current = devMockReplay;

  const handleToggleDevMockReplay = useCallback(() => {
    if (!import.meta.env.DEV) return;
    setDevMockReplay((prev) => {
      const next = !prev;
      devMockReplayRef.current = next;
      try {
        window.localStorage.setItem('drawing_audit_dev_mock_replay', String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  // Google Drive Auth & Folder State (access token is kept strictly in memory)
  const [googleUser, setGoogleUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState<boolean>(false);
  const [linkedFolder, setLinkedFolder] = useState<DriveFolder | null>(() => loadSavedFolder());
  const [autoUploadToDrive, setAutoUploadToDrive] = useState<boolean>(true);
  const [isFolderModalOpen, setIsFolderModalOpen] = useState<boolean>(false);
  const [uploadState, setUploadState] = useState<UploadState>({ status: 'idle' });

  // Confirmation dialog for overwriting existing Drive files
  const [pendingOverwrite, setPendingOverwrite] = useState<{
    file: File;
    existing: DrivePdfFile;
    folder: DriveFolder;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState<boolean>(false);
  const [benchmarkSaveStates, setBenchmarkSaveStates] = useState<
    Record<string, BenchmarkSaveState>
  >({});
  const [showAccessKeyPrompt, setShowAccessKeyPrompt] = useState<boolean>(false);
  const [accessKeyInput, setAccessKeyInput] = useState<string>(() => getStoredAccessKey());
  const [accessKeyError, setAccessKeyError] = useState<string | null>(null);
  const pendingAccessKeyRetryIdsRef = useRef<Set<string>>(new Set());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const revisionFileInputRef = useRef<HTMLInputElement | null>(null);
  const revisionTargetItemIdRef = useRef<string | null>(null);
  const driveSectionRef = useRef<HTMLDivElement | null>(null);
  const dragDepthRef = useRef<number>(0);
  const blobUrlsRef = useRef<Set<string>>(new Set());
  const batchItemsRef = useRef<BatchAuditItem[]>([]);
  const isWorkerRunningRef = useRef<boolean>(false);
  const activeAbortRef = useRef<{ itemId: string; controller: AbortController } | null>(null);
  const isUnmountedRef = useRef<boolean>(false);
  const replaceNextSelectionRef = useRef<boolean>(false);

  const currentAuditConfig = useMemo<BatchAuditConfig>(
    () => ({
      standard: selectedStandard,
      isAssembly,
      isWelded: isAssembly && isWelded,
      weldingStandard:
        isAssembly && isWelded
          ? (weldingStandard ??
            (selectedStandard === 'ISO 1101:2017' ? 'ISO 2553:2019' : 'AWS A2.4:2007'))
          : null,
      reasoningDepth,
    }),
    [selectedStandard, isAssembly, isWelded, weldingStandard, reasoningDepth],
  );

  const activeItem = useMemo<BatchAuditItem | null>(
    () => batchItems.find((item) => item.id === activeItemId) ?? batchItems[0] ?? null,
    [batchItems, activeItemId],
  );

  const selectedFile = activeItem?.file ?? null;
  const selectedBlobUrl = activeItem?.blobUrl ?? null;
  const inspection = activeItem?.inspection ?? null;
  const isInspecting = activeItem?.isInspecting ?? false;
  const auditState: AuditRunState = activeItem?.auditState ?? { status: 'idle' };

  const updateBatchItems = useCallback(
    (updater: (prev: BatchAuditItem[]) => BatchAuditItem[]) => {
      const next = syncQueuedPositions(updater(batchItemsRef.current));
      batchItemsRef.current = next;
      if (!isUnmountedRef.current) {
        setBatchItems(next);
      }
      return next;
    },
    [],
  );

  // Initialize Firebase Auth listener when Drive sync is enabled (token stays strictly in memory)
  useEffect(() => {
    if (!DRIVE_ENABLED) {
      return;
    }
    const unsubscribe = initAuth(
      (user, token) => {
        setGoogleUser(user);
        setAccessToken(token);
      },
      () => {
        setGoogleUser(null);
        setAccessToken(null);
      },
    );
    return () => unsubscribe();
  }, []);

  // Clean up all created object URLs and abort pending audit on unmount
  useEffect(() => {
    isUnmountedRef.current = false;
    const urls = blobUrlsRef.current;
    return () => {
      isUnmountedRef.current = true;
      activeAbortRef.current?.controller.abort();
      activeAbortRef.current = null;
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  // Sync Light / Dark interface theme class on <html> and persist preference
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors
    }
  }, [theme]);

  // Persist selected audit standard preference
  useEffect(() => {
    try {
      window.localStorage.setItem(AUDIT_STANDARD_STORAGE_KEY, selectedStandard);
    } catch {
      // Ignore storage write errors
    }
  }, [selectedStandard]);

  // Persist assembly / welded / welding-standard workflow state
  useEffect(() => {
    try {
      window.localStorage.setItem(ASSEMBLY_MODE_STORAGE_KEY, String(isAssembly));
      window.localStorage.setItem(WELDED_ASSEMBLY_STORAGE_KEY, String(isAssembly && isWelded));
      if (isAssembly && isWelded && weldingStandard) {
        window.localStorage.setItem(WELDING_STANDARD_STORAGE_KEY, weldingStandard);
      } else {
        window.localStorage.removeItem(WELDING_STANDARD_STORAGE_KEY);
      }
    } catch {
      // Ignore storage write errors
    }
  }, [isAssembly, isWelded, weldingStandard]);

  // Persist selected analysis depth preference
  useEffect(() => {
    try {
      window.localStorage.setItem(REASONING_DEPTH_STORAGE_KEY, reasoningDepth);
    } catch {
      // Ignore storage write errors
    }
  }, [reasoningDepth]);

  // Step 1 handler: setting Assembly = No automatically resets & hides Steps 2 and 3
  const handleSetIsAssembly = useCallback((value: boolean) => {
    setIsAssembly(value);
    if (!value) {
      setIsWelded(false);
      setWeldingStandard(null);
    }
  }, []);

  // Step 2 handler: setting Welded = No automatically resets & hides Step 3
  const handleSetIsWelded = useCallback(
    (value: boolean) => {
      setIsWelded(value);
      if (!value) {
        setWeldingStandard(null);
      } else {
        setWeldingStandard(
          (prev) => prev ?? (selectedStandard === 'ISO 1101:2017' ? 'ISO 2553:2019' : 'AWS A2.4:2007'),
        );
      }
    },
    [selectedStandard],
  );

  // Persist non-sensitive linked folder metadata (never tokens)
  useEffect(() => {
    try {
      if (linkedFolder) {
        window.localStorage.setItem(LINKED_FOLDER_STORAGE_KEY, JSON.stringify(linkedFolder));
      } else {
        window.localStorage.removeItem(LINKED_FOLDER_STORAGE_KEY);
      }
    } catch {
      // Ignore storage write errors
    }
  }, [linkedFolder]);

  const handleAuthExpired = useCallback(() => {
    clearCachedToken();
    setAccessToken(null);
    setGoogleUser(null);
    setErrorMessage('Your Google Drive session expired. Please sign in with Google again.');
  }, []);

  useEffect(() => {
    if (!accessToken || !linkedFolder) {
      return;
    }

    let cancelled = false;
    getDriveFolderById(accessToken, linkedFolder.id)
      .then((resolved) => {
        if (cancelled) return;
        setLinkedFolder((prev) => {
          if (!prev || prev.id !== resolved.id) return prev;
          if (prev.name === resolved.name && prev.webViewLink === resolved.webViewLink) {
            return prev;
          }
          return resolved;
        });
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof DriveAuthExpiredError) {
          handleAuthExpired();
        }
      });

    return () => {
      cancelled = true;
    };
  }, [accessToken, linkedFolder?.id, handleAuthExpired]);

  const performDriveUpload = useCallback(
    async (file: File, folder: DriveFolder, overwriteFileId?: string) => {
      const token = accessToken ?? getAccessToken();
      if (!token) {
        setUploadState({
          status: 'error',
          message: 'Sign in with Google to upload drawings to your Drive folder.',
        });
        return;
      }

      setUploadState({ status: 'uploading', fileName: file.name });
      try {
        const uploaded = await uploadPdfToFolder(token, file, folder.id, overwriteFileId);
        setUploadState({
          status: 'uploaded',
          driveFile: uploaded,
          folderName: folder.name,
        });
      } catch (err) {
        if (err instanceof DriveAuthExpiredError) {
          handleAuthExpired();
          setUploadState({ status: 'idle' });
          return;
        }
        setUploadState({
          status: 'error',
          message: err instanceof Error ? err.message : 'Failed to upload PDF to Google Drive.',
        });
      }
    },
    [accessToken, handleAuthExpired],
  );

  const initiateDriveUpload = useCallback(
    async (file: File, folder: DriveFolder) => {
      const token = accessToken ?? getAccessToken();
      if (!token) {
        setErrorMessage('Sign in with Google to upload to your Drive folder.');
        return;
      }

      setUploadState({ status: 'uploading', fileName: file.name });
      try {
        const existing = await findExistingPdfInFolder(token, folder.id, file.name);
        if (existing) {
          setUploadState({ status: 'idle' });
          setPendingOverwrite({ file, existing, folder });
          return;
        }
        await performDriveUpload(file, folder);
      } catch (err) {
        if (err instanceof DriveAuthExpiredError) {
          handleAuthExpired();
          setUploadState({ status: 'idle' });
          return;
        }
        setUploadState({
          status: 'error',
          message: err instanceof Error ? err.message : 'Could not check Google Drive folder.',
        });
      }
    },
    [accessToken, handleAuthExpired, performDriveUpload],
  );

  const drainBatchQueue = useCallback(async () => {
    if (isWorkerRunningRef.current) return;
    isWorkerRunningRef.current = true;
    let pausedForAccessKey = false;

    try {
      while (!isUnmountedRef.current) {
        const nextItem = batchItemsRef.current.find((item) => item.status === 'queued');
        if (!nextItem) break;

        const itemId = nextItem.id;
        const config = nextItem.config;
        const controller = new AbortController();
        activeAbortRef.current = { itemId, controller };

        // Ensure page count metadata is inspected before auditing
        let resolvedInspection = nextItem.inspection;
        if (!resolvedInspection) {
          try {
            resolvedInspection = await inspectPdfFile(nextItem.file);
            if (!controller.signal.aborted && !isUnmountedRef.current) {
              updateBatchItems((prev) =>
                prev.map((item) =>
                  item.id === itemId
                    ? { ...item, inspection: resolvedInspection, isInspecting: false }
                    : item,
                ),
              );
            }
          } catch {
            if (!isUnmountedRef.current) {
              updateBatchItems((prev) =>
                prev.map((item) =>
                  item.id === itemId ? { ...item, isInspecting: false } : item,
                ),
              );
            }
          }
        }

        // Verify item is still queued and was not cancelled/removed while inspecting
        const currentTarget = batchItemsRef.current.find(
          (item) => item.id === itemId && item.status === 'queued',
        );
        if (!currentTarget || controller.signal.aborted || isUnmountedRef.current) {
          if (activeAbortRef.current?.itemId === itemId) {
            activeAbortRef.current = null;
          }
          continue;
        }

        const totalPages =
          resolvedInspection &&
          Number.isFinite(resolvedInspection.pageCount) &&
          resolvedInspection.pageCount > 0
            ? Math.floor(resolvedInspection.pageCount)
            : 1;

        const startedAt = Date.now();
        updateBatchItems((prev) =>
          prev.map((item) =>
            item.id === itemId
              ? {
                  ...item,
                  status: 'analyzing',
                  auditState: {
                    status: 'analyzing',
                    fileName: item.file.name,
                    standard: config.standard,
                    isAssembly: config.isAssembly,
                    isWelded: config.isWelded,
                    weldingStandard: config.weldingStandard,
                    startedAt,
                    progress: {
                      totalPages,
                      processedPages: 0,
                      currentPage: 1,
                      percent: totalPages > 1 ? 3 : 10,
                      stage: 'preparing',
                      statusText: item.previousRevision
                        ? 'Comparing sheets against previous revision...'
                        : totalPages > 1
                          ? `Preparing ${totalPages}-sheet drawing for audit...`
                          : 'Preparing drawing sheet for audit...',
                    },
                  },
                }
              : item,
          ),
        );

        try {
          const report = await analyzeDrawingPdf(currentTarget.file, {
            pageCount: totalPages,
            standard: config.standard,
            isAssembly: config.isAssembly,
            isWelded: config.isWelded,
            weldingStandard: config.weldingStandard,
            reasoningDepth: config.reasoningDepth,
            mockReplay: import.meta.env.DEV ? devMockReplayRef.current : false,
            previousRevision: currentTarget.previousRevision ?? null,
            signal: controller.signal,
            onProgress: (progress) => {
              if (controller.signal.aborted || isUnmountedRef.current) return;
              updateBatchItems((prev) =>
                prev.map((item) =>
                  item.id === itemId && item.auditState.status === 'analyzing'
                    ? { ...item, auditState: { ...item.auditState, progress } }
                    : item,
                ),
              );
            },
          });

          if (!controller.signal.aborted && !isUnmountedRef.current) {
            const localSavedDecisions = loadLocalFindingDecisions(
              currentTarget.file.name,
              report.rulebookVersion,
            );
            const hydratedReport = applyFindingDecisionsToReport(report, localSavedDecisions);
            updateBatchItems((prev) =>
              prev.map((item) =>
                item.id === itemId
                  ? {
                      ...item,
                      previousRevision: null,
                      status: 'complete',
                      auditState: { status: 'complete', report: hydratedReport },
                    }
                  : item,
              ),
            );
            setBenchmarkSaveStates((prev) => ({ ...prev, [itemId]: { status: 'idle' } }));

            // Merge cloud-saved decisions if the user is signed into Firebase Auth
            void loadFirestoreFindingDecisions(
              currentTarget.file.name,
              report.rulebookVersion,
            )
              .then((cloudDecisions) => {
                if (!cloudDecisions || isUnmountedRef.current) return;
                const merged = { ...cloudDecisions, ...localSavedDecisions };
                saveLocalFindingDecisions(
                  currentTarget.file.name,
                  report.rulebookVersion,
                  merged,
                );
                updateBatchItems((prev) =>
                  prev.map((item) =>
                    item.id === itemId && item.auditState.status === 'complete'
                      ? {
                          ...item,
                          auditState: {
                            status: 'complete',
                            report: applyFindingDecisionsToReport(item.auditState.report, merged),
                          },
                        }
                      : item,
                  ),
                );
              })
              .catch(() => {
                // Local decisions already loaded; Firestore read error is logged
              });
          }
        } catch (err) {
          if (err instanceof AccessKeyRequiredError) {
            pausedForAccessKey = true;
            pendingAccessKeyRetryIdsRef.current.add(itemId);
            if (!isUnmountedRef.current) {
              setShowAccessKeyPrompt(true);
              setAccessKeyError(err.message || 'Access key required');
              updateBatchItems((prev) =>
                prev.map((item) =>
                  item.id === itemId
                    ? {
                        ...item,
                        status: 'error',
                        auditState: {
                          status: 'error',
                          message: err.message || 'Access key required',
                        },
                      }
                    : item,
                ),
              );
            }
            break;
          }
          if (controller.signal.aborted || isUnmountedRef.current) {
            if (!isUnmountedRef.current) {
              updateBatchItems((prev) =>
                prev.map((item) =>
                  item.id === itemId && item.status === 'analyzing'
                    ? {
                        ...item,
                        status: 'cancelled',
                        auditState: { status: 'idle' },
                      }
                    : item,
                ),
              );
            }
          } else {
            const message =
              err instanceof Error
                ? err.message
                : 'Unable to complete the engineering design review. Please retry.';
            updateBatchItems((prev) =>
              prev.map((item) =>
                item.id === itemId
                  ? {
                      ...item,
                      status: 'error',
                      auditState: { status: 'error', message },
                    }
                  : item,
              ),
            );
          }
        } finally {
          if (activeAbortRef.current?.itemId === itemId) {
            activeAbortRef.current = null;
          }
        }
      }
    } finally {
      isWorkerRunningRef.current = false;
      if (
        !pausedForAccessKey &&
        !isUnmountedRef.current &&
        batchItemsRef.current.some((item) => item.status === 'queued')
      ) {
        void drainBatchQueue();
      }
    }
  }, [updateBatchItems]);

  const handleSubmitAccessKey = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const trimmed = accessKeyInput.trim();
      if (!trimmed) {
        setAccessKeyError('Please enter the access key.');
        return;
      }

      setStoredAccessKey(trimmed);
      setAccessKeyError(null);
      setShowAccessKeyPrompt(false);

      const retryIds = new Set(pendingAccessKeyRetryIdsRef.current);
      pendingAccessKeyRetryIdsRef.current.clear();

      if (retryIds.size > 0) {
        updateBatchItems((prev) =>
          prev.map((item, idx) =>
            retryIds.has(item.id)
              ? {
                  ...item,
                  status: 'queued',
                  auditState: {
                    status: 'queued',
                    fileName: item.file.name,
                    standard: item.config.standard,
                    isAssembly: item.config.isAssembly,
                    isWelded: item.config.isWelded,
                    weldingStandard: item.config.weldingStandard,
                    queuePosition: idx + 1,
                    totalInBatch: prev.length,
                  },
                }
              : item,
          ),
        );
      }

      if (batchItemsRef.current.some((item) => item.status === 'queued')) {
        void drainBatchQueue();
      }
    },
    [accessKeyInput, drainBatchQueue, updateBatchItems],
  );

  const handleRetryItem = useCallback(
    (itemId: string) => {
      const configSnapshot: BatchAuditConfig = { ...currentAuditConfig };
      if (activeAbortRef.current?.itemId === itemId) {
        activeAbortRef.current.controller.abort();
        activeAbortRef.current = null;
      }
      updateBatchItems((prev) =>
        prev.map((item, idx) =>
          item.id === itemId
            ? {
                ...item,
                config: configSnapshot,
                status: 'queued',
                auditState: {
                  status: 'queued',
                  fileName: item.file.name,
                  standard: configSnapshot.standard,
                  isAssembly: configSnapshot.isAssembly,
                  isWelded: configSnapshot.isWelded,
                  weldingStandard: configSnapshot.weldingStandard,
                  queuePosition: idx + 1,
                  totalInBatch: prev.length,
                },
              }
            : item,
        ),
      );
      void drainBatchQueue();
    },
    [currentAuditConfig, drainBatchQueue, updateBatchItems],
  );

  const handleCancelItem = useCallback(
    (itemId: string) => {
      if (activeAbortRef.current?.itemId === itemId) {
        activeAbortRef.current.controller.abort();
        activeAbortRef.current = null;
      }
      updateBatchItems((prev) =>
        prev.map((item) =>
          item.id === itemId && (item.status === 'analyzing' || item.status === 'queued')
            ? {
                ...item,
                status: 'cancelled',
                auditState: { status: 'idle' },
              }
            : item,
        ),
      );
    },
    [updateBatchItems],
  );

  const handleStopBatch = useCallback(() => {
    updateBatchItems((prev) =>
      prev.map((item) =>
        item.status === 'queued' || item.status === 'analyzing'
          ? {
              ...item,
              status: 'cancelled',
              auditState: { status: 'idle' },
            }
          : item,
      ),
    );
    activeAbortRef.current?.controller.abort();
    activeAbortRef.current = null;
  }, [updateBatchItems]);

  const handleRerunAll = useCallback(() => {
    const configSnapshot: BatchAuditConfig = { ...currentAuditConfig };
    activeAbortRef.current?.controller.abort();
    activeAbortRef.current = null;
    updateBatchItems((prev) =>
      prev.map((item, idx) => ({
        ...item,
        config: configSnapshot,
        status: 'queued',
        auditState: {
          status: 'queued',
          fileName: item.file.name,
          standard: configSnapshot.standard,
          isAssembly: configSnapshot.isAssembly,
          isWelded: configSnapshot.isWelded,
          weldingStandard: configSnapshot.weldingStandard,
          queuePosition: idx + 1,
          totalInBatch: prev.length,
        },
      })),
    );
    void drainBatchQueue();
  }, [currentAuditConfig, drainBatchQueue, updateBatchItems]);

  const handleRemoveItem = useCallback(
    (itemId: string) => {
      if (activeAbortRef.current?.itemId === itemId) {
        activeAbortRef.current.controller.abort();
        activeAbortRef.current = null;
      }
      const next = updateBatchItems((prev) => prev.filter((item) => item.id !== itemId));
      setBenchmarkSaveStates((prev) => {
        if (!(itemId in prev)) return prev;
        const { [itemId]: _removed, ...rest } = prev;
        return rest;
      });
      if (next.length === 0) {
        setActiveItemId(null);
        setIsPreviewOpen(false);
        setUploadState({ status: 'idle' });
      } else if (activeItemId === itemId) {
        setActiveItemId(next[0].id);
      }
    },
    [activeItemId, updateBatchItems],
  );

  const handleSetFindingDecision = useCallback(
    (itemId: string, findingId: string, decision: FindingReviewDecision | undefined) => {
      let updatedFileName = '';
      let updatedRulebook = '';
      let nextDecisionsMap: Record<string, FindingReviewDecision> | null = null;

      updateBatchItems((prev) =>
        prev.map((item) => {
          if (item.id !== itemId || item.auditState.status !== 'complete') {
            return item;
          }
          const nextReport = updateFindingDecisionInReport(
            item.auditState.report,
            findingId,
            decision,
          );
          updatedFileName = item.file.name;
          updatedRulebook = nextReport.rulebookVersion;
          nextDecisionsMap = extractFindingDecisionsMap(nextReport.findings);
          return {
            ...item,
            auditState: { status: 'complete', report: nextReport },
          };
        }),
      );

      if (updatedFileName && updatedRulebook && nextDecisionsMap) {
        saveLocalFindingDecisions(updatedFileName, updatedRulebook, nextDecisionsMap);
        void saveFirestoreFindingDecisions(
          updatedFileName,
          updatedRulebook,
          nextDecisionsMap,
        ).catch(() => {
          // Local choice is already saved; Firestore sync errors are logged
        });
        setBenchmarkSaveStates((prev) =>
          prev[itemId]?.status === 'saved' ? { ...prev, [itemId]: { status: 'idle' } } : prev,
        );
      }
    },
    [updateBatchItems],
  );

  const handleSaveToBenchmark = useCallback(async (itemId: string) => {
    const target = batchItemsRef.current.find((item) => item.id === itemId);
    if (!target || target.auditState.status !== 'complete') return;

    setBenchmarkSaveStates((prev) => ({ ...prev, [itemId]: { status: 'saving' } }));
    try {
      const result = await saveReviewedDrawingToBenchmark({
        fileName: target.file.name,
        report: target.auditState.report,
      });
      if (!isUnmountedRef.current) {
        setBenchmarkSaveStates((prev) => ({
          ...prev,
          [itemId]: {
            status: 'saved',
            savedId: result.id,
            totalBenchmarks: result.totalBenchmarks,
          },
        }));
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to save drawing to benchmark set.';
      if (!isUnmountedRef.current) {
        setBenchmarkSaveStates((prev) => ({
          ...prev,
          [itemId]: { status: 'error', message },
        }));
      }
    }
  }, []);

  const enqueuePdfFiles = useCallback(
    (
      rawFiles: File[],
      options?: {
        skipAutoUpload?: boolean;
        existingDriveFile?: DrivePdfFile;
        replaceExisting?: boolean;
      },
    ) => {
      if (rawFiles.length === 0) return;

      const validFiles: File[] = [];
      const invalidNames: string[] = [];
      for (const file of rawFiles) {
        if (isPdfFile(file)) {
          validFiles.push(file);
        } else {
          invalidNames.push(file.name);
        }
      }

      if (validFiles.length === 0) {
        setErrorMessage(
          invalidNames.length === 1
            ? `"${invalidNames[0]}" is not a PDF document. Please select files ending in .pdf.`
            : 'None of the selected files are PDF documents. Please select files ending in .pdf.',
        );
        setNoticeMessage(null);
        return;
      }

      setErrorMessage(null);
      if (invalidNames.length > 0) {
        setNoticeMessage(
          `Skipped ${invalidNames.length} non-PDF ${invalidNames.length === 1 ? 'file' : 'files'}: ${invalidNames.slice(0, 3).join(', ')}${invalidNames.length > 3 ? '...' : ''}.`,
        );
      } else {
        setNoticeMessage(null);
      }

      const shouldReplace = Boolean(options?.replaceExisting);
      const wasEmpty = shouldReplace || batchItemsRef.current.length === 0;
      if (shouldReplace) {
        activeAbortRef.current?.controller.abort();
        activeAbortRef.current = null;
      }

      const configSnapshot: BatchAuditConfig = { ...currentAuditConfig };
      const now = Date.now();
      const baseCount = shouldReplace ? 0 : batchItemsRef.current.length;
      const totalAfterAdd = baseCount + validFiles.length;

      const createdItems: BatchAuditItem[] = validFiles.map((file, idx) => {
        const blobUrl = URL.createObjectURL(file);
        blobUrlsRef.current.add(blobUrl);
        const id = `${file.name}-${file.size}-${file.lastModified}-${now}-${idx}-${Math.random().toString(36).slice(2, 7)}`;
        return {
          id,
          file,
          blobUrl,
          inspection: null,
          isInspecting: true,
          config: configSnapshot,
          status: 'queued',
          queuedAt: now + idx,
          auditState: {
            status: 'queued',
            fileName: file.name,
            standard: configSnapshot.standard,
            isAssembly: configSnapshot.isAssembly,
            isWelded: configSnapshot.isWelded,
            weldingStandard: configSnapshot.weldingStandard,
            queuePosition: baseCount + idx + 1,
            totalInBatch: totalAfterAdd,
          },
        };
      });

      const nextList = updateBatchItems((prev) =>
        shouldReplace ? createdItems : [...prev, ...createdItems],
      );

      // Select active item and decide whether to jump into Review workspace
      if (wasEmpty && createdItems.length === 1) {
        setActiveItemId(createdItems[0].id);
        setIsPreviewOpen(true);
      } else if (!activeItemId || shouldReplace) {
        setActiveItemId(nextList[0]?.id ?? null);
      }

      // Update Drive upload banner state for single-file flow
      if (wasEmpty && createdItems.length === 1) {
        if (options?.existingDriveFile && linkedFolder) {
          setUploadState({
            status: 'uploaded',
            driveFile: options.existingDriveFile,
            folderName: linkedFolder.name,
          });
        } else {
          setUploadState({ status: 'idle' });
        }

        const token = accessToken ?? getAccessToken();
        if (!options?.skipAutoUpload && autoUploadToDrive && linkedFolder && token) {
          void initiateDriveUpload(createdItems[0].file, linkedFolder);
        }
      }

      // Inspect metadata (page count & paper format) in parallel for quick display in the queue
      createdItems.forEach((created) => {
        inspectPdfFile(created.file)
          .then((result) => {
            if (isUnmountedRef.current) return;
            updateBatchItems((prev) =>
              prev.map((item) =>
                item.id === created.id
                  ? { ...item, inspection: result, isInspecting: false }
                  : item,
              ),
            );
          })
          .catch(() => {
            if (isUnmountedRef.current) return;
            updateBatchItems((prev) =>
              prev.map((item) =>
                item.id === created.id ? { ...item, isInspecting: false } : item,
              ),
            );
          });
      });

      // Kick off sequential background queue worker
      void drainBatchQueue();
    },
    [
      accessToken,
      activeItemId,
      autoUploadToDrive,
      currentAuditConfig,
      drainBatchQueue,
      initiateDriveUpload,
      linkedFolder,
      updateBatchItems,
    ],
  );

  const handleGoogleSignIn = async () => {
    setIsSigningIn(true);
    setErrorMessage(null);
    setNoticeMessage(null);
    try {
      const result = await googleSignIn();
      setGoogleUser(result.user);
      setAccessToken(result.accessToken);
      if (!linkedFolder) {
        setIsFolderModalOpen(true);
      }
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : 'Unable to sign in with Google. Please try again.',
        );
      }
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleGoogleLogout = async () => {
    await logout();
    setGoogleUser(null);
    setAccessToken(null);
    setUploadState({ status: 'idle' });
  };

  const handleConfirmOverwrite = async () => {
    if (!pendingOverwrite) return;
    setConfirmBusy(true);
    const { file, existing, folder } = pendingOverwrite;
    setPendingOverwrite(null);
    try {
      await performDriveUpload(file, folder, existing.id);
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleUploadAsNewCopy = async () => {
    if (!pendingOverwrite) return;
    setConfirmBusy(true);
    const { file, folder } = pendingOverwrite;
    setPendingOverwrite(null);
    try {
      await performDriveUpload(file, folder);
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleFileInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;
    const fileArray = Array.from(files);
    const shouldReplace = replaceNextSelectionRef.current;
    replaceNextSelectionRef.current = false;
    event.target.value = '';
    enqueuePdfFiles(fileArray, { replaceExisting: shouldReplace });
  };

  const triggerFilePicker = (options?: { replace?: boolean }) => {
    replaceNextSelectionRef.current = Boolean(options?.replace);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const triggerRevisionUpload = useCallback((itemId: string) => {
    const target = batchItemsRef.current.find((item) => item.id === itemId);
    if (!target || target.auditState.status !== 'complete') return;
    revisionTargetItemIdRef.current = itemId;
    if (revisionFileInputRef.current) {
      revisionFileInputRef.current.value = '';
      revisionFileInputRef.current.click();
    }
  }, []);

  const handleRevisionFileInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    const targetId = revisionTargetItemIdRef.current;
    revisionTargetItemIdRef.current = null;
    event.target.value = '';
    if (!file || !targetId) return;

    if (!isPdfFile(file)) {
      setErrorMessage(
        `"${file.name}" is not a PDF document. Please select a file ending in .pdf.`,
      );
      setNoticeMessage(null);
      return;
    }

    const target = batchItemsRef.current.find((item) => item.id === targetId);
    if (!target || target.auditState.status !== 'complete') return;

    setErrorMessage(null);
    setNoticeMessage(null);

    if (activeAbortRef.current?.itemId === targetId) {
      activeAbortRef.current.controller.abort();
      activeAbortRef.current = null;
    }

    const blobUrl = URL.createObjectURL(file);
    blobUrlsRef.current.add(blobUrl);

    const previousRevision = {
      file: target.file,
      fileName: target.file.name,
      report: target.auditState.report,
    };
    const configSnapshot = target.config;

    updateBatchItems((prev) =>
      prev.map((item, idx) =>
        item.id === targetId
          ? {
              ...item,
              file,
              blobUrl,
              inspection: null,
              isInspecting: true,
              previousRevision,
              status: 'queued',
              auditState: {
                status: 'queued',
                fileName: file.name,
                standard: configSnapshot.standard,
                isAssembly: configSnapshot.isAssembly,
                isWelded: configSnapshot.isWelded,
                weldingStandard: configSnapshot.weldingStandard,
                queuePosition: idx + 1,
                totalInBatch: prev.length,
              },
            }
          : item,
      ),
    );

    setBenchmarkSaveStates((prev) => ({ ...prev, [targetId]: { status: 'idle' } }));
    setActiveItemId(targetId);

    inspectPdfFile(file)
      .then((result) => {
        if (isUnmountedRef.current) return;
        updateBatchItems((prev) =>
          prev.map((item) =>
            item.id === targetId && item.file === file
              ? { ...item, inspection: result, isInspecting: false }
              : item,
          ),
        );
      })
      .catch(() => {
        if (isUnmountedRef.current) return;
        updateBatchItems((prev) =>
          prev.map((item) =>
            item.id === targetId && item.file === file ? { ...item, isInspecting: false } : item,
          ),
        );
      });

    void drainBatchQueue();
  };

  const handleClearFile = () => {
    activeAbortRef.current?.controller.abort();
    activeAbortRef.current = null;
    updateBatchItems(() => []);
    setActiveItemId(null);
    setIsPreviewOpen(false);
    setErrorMessage(null);
    setNoticeMessage(null);
    setUploadState({ status: 'idle' });
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleLoadSample = () => {
    const sampleFile = createSamplePdfFile();
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    enqueuePdfFiles([sampleFile], { skipAutoUpload: true });
  };

  const handleDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);

    const files = event.dataTransfer.files;
    if (!files || files.length === 0) return;
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    enqueuePdfFiles(Array.from(files));
  };

  const handleNavPreview = () => {
    if (selectedFile && selectedBlobUrl) {
      setIsPreviewOpen(true);
      setNoticeMessage(null);
    } else {
      setNoticeMessage('Select an engineering drawing PDF first to open the review workspace.');
      fileInputRef.current?.focus();
    }
  };

  const handleNavDriveFolder = () => {
    if (isPreviewOpen) {
      setIsPreviewOpen(false);
    }
    if (accessToken) {
      setIsFolderModalOpen(true);
    } else {
      requestAnimationFrame(() => {
        driveSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
  };

  const isDriveConnected = DRIVE_ENABLED && Boolean(accessToken && googleUser);

  return (
    <div className="min-h-screen flex flex-col bg-blueprint-mosaic text-slate-900 dark:text-slate-100 transition-colors duration-200">
      {/* Hidden file input for when user triggers Select PDFs from preview mode */}
      {isPreviewOpen && (
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,application/pdf"
          multiple
          onChange={handleFileInputChange}
          className="sr-only"
          aria-label="Choose one or more PDF files"
        />
      )}

      {/* Hidden file input for uploading a new revision of an already-audited drawing */}
      <input
        ref={revisionFileInputRef}
        type="file"
        accept=".pdf,application/pdf"
        onChange={handleRevisionFileInputChange}
        className="sr-only"
        aria-label="Upload new revision PDF"
      />

      {/* Top Bar — 3-Zone Contract */}
      <header className="h-16 shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-8 flex items-center justify-between gap-8 transition-colors duration-200">
        {/* Zone 1: Single text element wordmark */}
        <button
          type="button"
          onClick={() => setIsPreviewOpen(false)}
          className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-50 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded"
        >
          Drawing Audit
        </button>

        {/* Zone 2: Clean single-line text navigation links */}
        <nav
          aria-label="Primary navigation"
          className="flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-400"
        >
          <button
            type="button"
            onClick={() => setIsPreviewOpen(false)}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
              !isPreviewOpen
                ? 'border-slate-900 text-slate-900 dark:border-sky-400 dark:text-white'
                : 'border-transparent hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            Upload
          </button>
          <button
            type="button"
            onClick={handleNavPreview}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
              isPreviewOpen
                ? 'border-slate-900 text-slate-900 dark:border-sky-400 dark:text-white'
                : 'border-transparent hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            Review
          </button>
          {DRIVE_ENABLED && (
            <button
              type="button"
              onClick={handleNavDriveFolder}
              className="py-1 border-b-2 border-transparent hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              Drive Folder
            </button>
          )}
        </nav>

        {/* Zone 3: Primary action */}
        <div className="shrink-0 flex items-center gap-2.5">
          {import.meta.env.DEV && (
            <button
              type="button"
              role="switch"
              aria-checked={devMockReplay}
              onClick={handleToggleDevMockReplay}
              title="Development-only mode: replay saved audit reports or local fixtures without spending Gemini API credits"
              className={`px-3 py-1.5 text-xs font-mono font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                devMockReplay
                  ? 'bg-amber-100 text-amber-900 border-amber-300 hover:bg-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700'
                  : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
              }`}
            >
              Dev Replay: {devMockReplay ? 'ON' : 'OFF'}
            </button>
          )}
          <button
            type="button"
            onClick={() => triggerFilePicker()}
            className="px-4 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400 rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900"
          >
            Select PDFs
          </button>
        </div>
      </header>

      {/* Inline Access Key bar (shown only if server returns 401 with accessKeyRequired) */}
      {showAccessKeyPrompt && (
        <div
          className={
            isPreviewOpen
              ? 'w-full px-6 py-2.5 bg-amber-50 dark:bg-amber-950/60 border-b border-amber-200 dark:border-amber-800'
              : 'w-full max-w-[920px] mx-auto px-8 pt-6 -mb-4'
          }
        >
          <form
            onSubmit={handleSubmitAccessKey}
            className={
              isPreviewOpen
                ? 'flex flex-wrap items-center gap-3'
                : 'flex flex-wrap items-center gap-3 bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 rounded-xl px-4 py-3 shadow-sm'
            }
          >
            <label
              htmlFor="drawing-audit-access-key"
              className="text-xs font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap"
            >
              Access key
            </label>
            <input
              id="drawing-audit-access-key"
              type="password"
              value={accessKeyInput}
              onChange={(event) => {
                setAccessKeyInput(event.target.value);
                if (accessKeyError) setAccessKeyError(null);
              }}
              placeholder="Enter access key"
              autoComplete="off"
              autoFocus
              className="flex-1 min-w-[200px] px-3 py-1.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <button
              type="submit"
              className="px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400 rounded-lg transition-colors whitespace-nowrap"
            >
              Save &amp; retry
            </button>
            {accessKeyError && (
              <span className="w-full text-xs text-red-600 dark:text-red-400">
                {accessKeyError}
              </span>
            )}
          </form>
        </div>
      )}

      {/* Main Content */}
      {isPreviewOpen && activeItem && selectedFile && selectedBlobUrl ? (
        <PdfPreviewWorkspace
          file={selectedFile}
          blobUrl={selectedBlobUrl}
          selectedStandard={selectedStandard}
          auditState={auditState}
          batchItems={batchItems}
          activeBatchItemId={activeItem.id}
          onSelectBatchItem={(itemId) => setActiveItemId(itemId)}
          onSetFindingDecision={(findingId, decision) =>
            handleSetFindingDecision(activeItem.id, findingId, decision)
          }
          benchmarkSaveState={benchmarkSaveStates[activeItem.id] ?? { status: 'idle' }}
          onSaveToBenchmark={() => void handleSaveToBenchmark(activeItem.id)}
          onRunAudit={() => handleRetryItem(activeItem.id)}
          onUploadRevision={() => triggerRevisionUpload(activeItem.id)}
          onCancelAudit={() => handleCancelItem(activeItem.id)}
          onBack={() => setIsPreviewOpen(false)}
          onReplaceClick={() => triggerFilePicker()}
        />
      ) : (
        <DrawingUploadWorkspace
          theme={theme}
          onSetTheme={setTheme}
          driveEnabled={DRIVE_ENABLED}
          driveSectionRef={driveSectionRef}
          isDriveConnected={isDriveConnected}
          isSigningIn={isSigningIn}
          googleUser={googleUser}
          linkedFolder={linkedFolder}
          autoUploadToDrive={autoUploadToDrive}
          onSetAutoUploadToDrive={setAutoUploadToDrive}
          onGoogleSignIn={handleGoogleSignIn}
          onGoogleLogout={handleGoogleLogout}
          onOpenFolderModal={() => setIsFolderModalOpen(true)}
          selectedStandard={selectedStandard}
          onSetSelectedStandard={setSelectedStandard}
          isAssembly={isAssembly}
          onSetIsAssembly={handleSetIsAssembly}
          isWelded={isWelded}
          onSetIsWelded={handleSetIsWelded}
          weldingStandard={weldingStandard}
          onSetWeldingStandard={setWeldingStandard}
          reasoningDepth={reasoningDepth}
          onSetReasoningDepth={setReasoningDepth}
          errorMessage={errorMessage}
          onDismissError={() => setErrorMessage(null)}
          noticeMessage={noticeMessage}
          onDismissNotice={() => setNoticeMessage(null)}
          isDragging={isDragging}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          fileInputRef={fileInputRef}
          onFileInputChange={handleFileInputChange}
          batchItems={batchItems}
          currentAuditConfig={currentAuditConfig}
          activeItem={activeItem}
          selectedFile={selectedFile}
          inspection={inspection}
          isInspecting={isInspecting}
          auditState={auditState}
          uploadState={uploadState}
          onOpenReview={(itemId) => {
            if (itemId) {
              setActiveItemId(itemId);
            }
            setIsPreviewOpen(true);
          }}
          onRetryItem={handleRetryItem}
          onUploadRevision={triggerRevisionUpload}
          onRemoveItem={handleRemoveItem}
          onTriggerFilePicker={triggerFilePicker}
          onStopBatch={handleStopBatch}
          onRerunAll={handleRerunAll}
          onClearFile={handleClearFile}
          onInitiateDriveUpload={(file, folder) => void initiateDriveUpload(file, folder)}
          onLoadSample={handleLoadSample}
        />
      )}

      {/* Google Drive Folder Browser Modal */}
      <DriveFolderModal
        open={isFolderModalOpen}
        accessToken={accessToken}
        currentFolder={linkedFolder}
        onSelectFolder={(folder) => {
          setLinkedFolder(folder);
          setUploadState({ status: 'idle' });
        }}
        onAuthExpired={handleAuthExpired}
        onClose={() => setIsFolderModalOpen(false)}
      />

      {/* Explicit Confirmation Dialog: Overwrite existing PDF in Google Drive */}
      <ConfirmActionModal
        open={Boolean(pendingOverwrite)}
        title="Overwrite existing drawing in Google Drive?"
        description={
          pendingOverwrite
            ? `"${pendingOverwrite.file.name}" already exists in "${pendingOverwrite.folder.name}". You can replace the existing file's contents or upload this as a separate copy.`
            : ''
        }
        confirmLabel="Overwrite Existing"
        secondaryLabel="Upload as Copy"
        busy={confirmBusy}
        onConfirm={() => void handleConfirmOverwrite()}
        onSecondary={() => void handleUploadAsNewCopy()}
        onCancel={() => setPendingOverwrite(null)}
      />
    </div>
  );
}
