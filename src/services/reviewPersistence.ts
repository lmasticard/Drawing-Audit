import { initializeApp, getApps, getApp, type FirebaseOptions } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import {
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Firestore,
} from 'firebase/firestore';
import defaultFirebaseConfig from '../../firebase-applet-config.json';
import {
  formatAuditReportToMarkdown,
  getExecutiveVerdict,
  getFindingDecisionCounts,
  type AuditFinding,
  type BenchmarkDrawingRecord,
  type DrawingAuditReport,
  type FindingReviewDecision,
} from '../types/audit';
import { getStoredAccessKey } from './drawingAudit';

const LOCAL_DECISIONS_STORAGE_KEY = 'drawing_audit_finding_decisions_v1';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

let firestoreDb: Firestore | null = null;
let firebaseAuth: Auth | null = null;

function resolveFirestoreSetup(): { db: Firestore | null; auth: Auth | null } {
  if (firestoreDb && firebaseAuth) {
    return { db: firestoreDb, auth: firebaseAuth };
  }
  if (
    !defaultFirebaseConfig ||
    typeof defaultFirebaseConfig.apiKey !== 'string' ||
    !defaultFirebaseConfig.apiKey.trim() ||
    typeof defaultFirebaseConfig.projectId !== 'string' ||
    !defaultFirebaseConfig.projectId.trim()
  ) {
    return { db: null, auth: null };
  }

  try {
    const app =
      getApps().length > 0
        ? getApp()
        : initializeApp(defaultFirebaseConfig as FirebaseOptions);
    const databaseId =
      typeof defaultFirebaseConfig.firestoreDatabaseId === 'string' &&
      defaultFirebaseConfig.firestoreDatabaseId.trim()
        ? defaultFirebaseConfig.firestoreDatabaseId.trim()
        : undefined;
    firestoreDb = databaseId ? getFirestore(app, databaseId) : getFirestore(app);
    firebaseAuth = getAuth(app);
    return { db: firestoreDb, auth: firebaseAuth };
  } catch (err) {
    console.warn('[ReviewPersistence] Firestore initialization skipped:', err);
    return { db: null, auth: null };
  }
}

function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const { auth } = resolveFirestoreSetup();
  const currentUser = auth?.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: currentUser?.uid,
      email: currentUser?.email,
      emailVerified: currentUser?.emailVerified,
      isAnonymous: currentUser?.isAnonymous,
      tenantId: currentUser?.tenantId,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  const { db } = resolveFirestoreSetup();
  if (!db) return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined') {
  void testConnection();
}

function isValidDecision(value: unknown): value is FindingReviewDecision {
  return value === 'accepted' || value === 'rejected' || value === 'false_positive';
}

function hashString(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function sanitizeDocIdSegment(raw: string, maxLen = 40): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return (cleaned || 'item').slice(0, maxLen);
}

export function buildDrawingReviewKey(fileName: string, rulebookVersion: string): string {
  return `${fileName.trim().toLowerCase()}::${rulebookVersion.trim().toLowerCase()}`;
}

export function buildFindingFingerprint(
  finding: Pick<AuditFinding, 'pageNumber' | 'priority' | 'location' | 'description'>,
): string {
  const normalized = [
    String(finding.pageNumber || 1),
    finding.priority,
    finding.location.trim().toLowerCase().replace(/\s+/g, ' '),
    finding.description.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 160),
  ].join('|');
  return `fp_${hashString(normalized)}`;
}

export function extractFindingDecisionsMap(
  findings: AuditFinding[],
): Record<string, FindingReviewDecision> {
  const map: Record<string, FindingReviewDecision> = {};
  for (const finding of findings) {
    if (finding.reviewDecision && isValidDecision(finding.reviewDecision)) {
      map[buildFindingFingerprint(finding)] = finding.reviewDecision;
    }
  }
  return map;
}

export function applyFindingDecisionsToReport(
  report: DrawingAuditReport,
  decisionsByFingerprint: Record<string, FindingReviewDecision>,
): DrawingAuditReport {
  let changed = false;
  const updatedFindings = report.findings.map((finding) => {
    const fp = buildFindingFingerprint(finding);
    const saved = decisionsByFingerprint[fp] ?? decisionsByFingerprint[finding.id];
    const nextDecision = isValidDecision(saved) ? saved : finding.reviewDecision;
    if (nextDecision !== finding.reviewDecision) {
      changed = true;
      return {
        ...finding,
        reviewDecision: nextDecision,
      };
    }
    return finding;
  });

  if (!changed) {
    return report;
  }

  return {
    ...report,
    findings: updatedFindings,
    markdown: formatAuditReportToMarkdown(
      report.drawingName,
      report.executive_summary || report.generalAssessment,
      updatedFindings,
      {
        isWelded: report.isWelded,
        weldingStandard: report.weldingStandard,
      },
    ),
  };
}

export function updateFindingDecisionInReport(
  report: DrawingAuditReport,
  findingId: string,
  decision: FindingReviewDecision | undefined,
): DrawingAuditReport {
  const updatedFindings = report.findings.map((finding) => {
    if (finding.id !== findingId) return finding;
    if (!decision) {
      const { reviewDecision: _removed, ...rest } = finding;
      return rest;
    }
    return {
      ...finding,
      reviewDecision: decision,
    };
  });

  return {
    ...report,
    findings: updatedFindings,
    markdown: formatAuditReportToMarkdown(
      report.drawingName,
      report.executive_summary || report.generalAssessment,
      updatedFindings,
      {
        isWelded: report.isWelded,
        weldingStandard: report.weldingStandard,
      },
    ),
  };
}

function readAllLocalDecisions(): Record<string, Record<string, FindingReviewDecision>> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(LOCAL_DECISIONS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: Record<string, Record<string, FindingReviewDecision>> = {};
    for (const [reviewKey, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') continue;
      const validMap: Record<string, FindingReviewDecision> = {};
      for (const [fp, val] of Object.entries(entry as Record<string, unknown>)) {
        if (isValidDecision(val)) {
          validMap[fp] = val;
        }
      }
      if (Object.keys(validMap).length > 0) {
        clean[reviewKey] = validMap;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function loadLocalFindingDecisions(
  fileName: string,
  rulebookVersion: string,
): Record<string, FindingReviewDecision> {
  const all = readAllLocalDecisions();
  const key = buildDrawingReviewKey(fileName, rulebookVersion);
  return { ...(all[key] ?? {}) };
}

export function saveLocalFindingDecisions(
  fileName: string,
  rulebookVersion: string,
  decisions: Record<string, FindingReviewDecision>,
): void {
  if (typeof window === 'undefined') return;
  try {
    const all = readAllLocalDecisions();
    const key = buildDrawingReviewKey(fileName, rulebookVersion);
    if (Object.keys(decisions).length === 0) {
      delete all[key];
    } else {
      all[key] = decisions;
    }
    window.localStorage.setItem(LOCAL_DECISIONS_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Ignore localStorage quota or privacy mode errors
  }
}

function getReviewDocId(uid: string, reviewKey: string): string {
  const safeUid = sanitizeDocIdSegment(uid, 64);
  return `${safeUid}_${hashString(reviewKey)}`.slice(0, 128);
}

export async function loadFirestoreFindingDecisions(
  fileName: string,
  rulebookVersion: string,
): Promise<Record<string, FindingReviewDecision> | null> {
  const { db, auth } = resolveFirestoreSetup();
  const user = auth?.currentUser;
  if (!db || !user?.uid) return null;

  const reviewKey = buildDrawingReviewKey(fileName, rulebookVersion);
  const docId = getReviewDocId(user.uid, reviewKey);
  const path = `finding_reviews/${docId}`;

  try {
    const snap = await getDoc(doc(db, 'finding_reviews', docId));
    if (!snap.exists()) return null;
    const data = snap.data() as { decisions?: Record<string, unknown> };
    if (!data?.decisions || typeof data.decisions !== 'object') return null;
    const result: Record<string, FindingReviewDecision> = {};
    for (const [k, v] of Object.entries(data.decisions)) {
      if (isValidDecision(v)) {
        result[k] = v;
      }
    }
    return result;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveFirestoreFindingDecisions(
  fileName: string,
  rulebookVersion: string,
  decisions: Record<string, FindingReviewDecision>,
): Promise<boolean> {
  const { db, auth } = resolveFirestoreSetup();
  const user = auth?.currentUser;
  if (!db || !user?.uid || !user.emailVerified) return false;

  const reviewKey = buildDrawingReviewKey(fileName, rulebookVersion).slice(0, 256);
  const docId = getReviewDocId(user.uid, reviewKey);
  const docRef = doc(db, 'finding_reviews', docId);
  const path = `finding_reviews/${docId}`;

  const boundedDecisions: Record<string, FindingReviewDecision> = {};
  for (const [k, v] of Object.entries(decisions).slice(0, 500)) {
    if (isValidDecision(v)) {
      boundedDecisions[k.slice(0, 128)] = v;
    }
  }

  let exists = false;
  try {
    const existingSnap = await getDoc(docRef);
    exists = existingSnap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (exists) {
    try {
      await updateDoc(docRef, {
        decisions: boundedDecisions,
        updatedAt: serverTimestamp(),
      });
      return true;
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  } else {
    try {
      await setDoc(docRef, {
        ownerId: user.uid,
        reviewKey,
        fileName: fileName.trim().slice(0, 256) || 'drawing.pdf',
        rulebookVersion: rulebookVersion.trim().slice(0, 128) || 'ASME Y14.5-2018',
        decisions: boundedDecisions,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return true;
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }
}

export interface SaveBenchmarkResult {
  id: string;
  savedAt: string;
  storageLocations: Array<'server' | 'firestore'>;
  totalBenchmarks?: number;
}

export async function saveReviewedDrawingToBenchmark(params: {
  fileName: string;
  report: DrawingAuditReport;
}): Promise<SaveBenchmarkResult> {
  const { fileName, report } = params;
  const savedAt = new Date().toISOString();
  const verdict = getExecutiveVerdict(report.findings);
  const decisionCounts = getFindingDecisionCounts(report.findings);
  const slug = sanitizeDocIdSegment(fileName.replace(/\.pdf$/i, ''), 48);
  const generatedId = `bm_${slug}_${Date.now().toString(36)}`.slice(0, 120);

  const payload: BenchmarkDrawingRecord = {
    id: generatedId,
    savedAt,
    fileName,
    drawingName: report.drawingName || fileName,
    rulebookVersion: report.rulebookVersion,
    ruleCount: report.ruleCount,
    pageCount: report.pageCount,
    modelUsed: report.modelUsed,
    analyzedAt: report.analyzedAt,
    isAssembly: report.isAssembly,
    isWelded: report.isWelded,
    weldingStandard: report.weldingStandard ?? null,
    verdict,
    executive_summary: report.executive_summary || report.generalAssessment,
    decisionCounts,
    findings: report.findings,
    ...(report.reasoningDepth ? { reasoningDepth: report.reasoningDepth } : {}),
    ...(report.usage ? { usage: report.usage } : {}),
  };

  const storageLocations: Array<'server' | 'firestore'> = [];
  let resolvedId = generatedId;
  let totalBenchmarks: number | undefined;
  let serverErrorMessage: string | null = null;

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const accessKey = getStoredAccessKey();
    if (accessKey) {
      headers['X-Access-Key'] = accessKey;
    }
    const response = await fetch('/api/benchmarks', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errData = (await response.json().catch(() => ({}))) as { error?: string };
      serverErrorMessage = errData.error || `Server returned status ${response.status}`;
    } else {
      const data = (await response.json()) as {
        id?: string;
        totalBenchmarks?: number;
      };
      if (typeof data.id === 'string' && data.id.trim()) {
        resolvedId = data.id.trim();
      }
      if (typeof data.totalBenchmarks === 'number') {
        totalBenchmarks = data.totalBenchmarks;
      }
      storageLocations.push('server');
    }
  } catch (err) {
    serverErrorMessage =
      err instanceof Error ? err.message : 'Unable to reach benchmark endpoint.';
  }

  // Also persist to Firestore benchmarks collection when signed into verified Firebase Auth
  const { db, auth } = resolveFirestoreSetup();
  const user = auth?.currentUser;
  if (db && user?.uid && user.emailVerified) {
    const fsDocId = sanitizeDocIdSegment(resolvedId, 128);
    const path = `benchmarks/${fsDocId}`;
    const compactFindings = report.findings.slice(0, 200).map((f) => ({
      id: f.id.slice(0, 128),
      priority: f.priority,
      pageNumber: Math.max(1, Math.floor(f.pageNumber || 1)),
      location: f.location.slice(0, 256),
      description: f.description.slice(0, 2000),
      impact: f.impact.slice(0, 1000),
      recommendedFix: f.recommendedFix.slice(0, 1000),
      costImpact: Boolean(f.costImpact),
      category: f.category.slice(0, 128),
      ...(f.asmeCitation ? { asmeCitation: f.asmeCitation.slice(0, 128) } : {}),
      ...(f.unverifiedCitation ? { unverifiedCitation: true } : {}),
      ...(f.auditScope ? { auditScope: f.auditScope } : {}),
      ...(f.reviewDecision ? { reviewDecision: f.reviewDecision } : {}),
    }));

    try {
      await setDoc(doc(db, 'benchmarks', fsDocId), {
        ownerId: user.uid,
        fileName: fileName.trim().slice(0, 256) || 'drawing.pdf',
        drawingName: (report.drawingName || fileName).trim().slice(0, 256) || 'drawing',
        rulebookVersion: report.rulebookVersion.trim().slice(0, 128) || 'ASME Y14.5-2018',
        ruleCount: Math.max(0, Math.min(5000, Math.floor(report.ruleCount || 0))),
        pageCount: Math.max(1, Math.min(500, Math.floor(report.pageCount || 1))),
        modelUsed: report.modelUsed.trim().slice(0, 128) || 'unknown',
        analyzedAt: report.analyzedAt.trim().slice(0, 64) || savedAt,
        verdictStatus: verdict.status,
        verdictLabel: verdict.label.slice(0, 128),
        executiveSummary: (report.executive_summary || report.generalAssessment || '').slice(
          0,
          4000,
        ),
        acceptedCount: decisionCounts.accepted,
        rejectedCount: decisionCounts.rejected,
        falsePositiveCount: decisionCounts.falsePositive,
        unreviewedCount: decisionCounts.unreviewed,
        findings: compactFindings,
        createdAt: serverTimestamp(),
      });
      storageLocations.push('firestore');
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  if (storageLocations.length === 0) {
    throw new Error(serverErrorMessage || 'Could not save drawing to benchmark set.');
  }

  return {
    id: resolvedId,
    savedAt,
    storageLocations,
    totalBenchmarks,
  };
}
