import 'dotenv/config';
import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import {
  GoogleGenAI,
  PartMediaResolutionLevel,
  ThinkingLevel,
  Type,
  type Part,
  type Schema,
} from '@google/genai';
import { DEFAULT_GEMINI_MODEL } from './src/constants/model.ts';
import {
  createEmptyAuditUsage,
  getExecutiveVerdict,
  type AuditUsageSummary,
  type FindingReviewDecision,
} from './src/types/audit.ts';
import {
  appendReconcileSummaryNote,
  applyReconcileGuard,
  buildValidRuleIdSet,
  isCitationInRulebookSets,
  normalizeDefinedDatumLabel,
  normalizeDefinedDatums,
  normalizeFeatureControlFrames,
  normalizeModelFindings,
  normalizeSingleParagraph,
  parseDatumLettersFromReference,
  parseModelJsonResponse,
} from './src/utils/auditResponseCleanup.ts';
import {
  applyDocumentLevelFacts,
  extractSheetFacts,
  formatSheetFactsForPrompt,
  type SheetFacts,
  type SheetTextInput,
} from './src/lib/sheetFacts.ts';
import {
  applyFindingPolicy,
  CitationIndex,
  textLayerFindings,
  type SuppressedFinding,
} from './src/lib/findingPolicy.ts';

type AuditPriority = 'P0' | 'P1' | 'P2' | 'P3';
type AuditStandard = 'ASME Y14.5-2018' | 'ISO 1101:2017';
type WeldingStandard = 'AWS A2.4:2007' | 'ISO 2553:2019';
type AuditFindingScope = 'gdt' | 'welding';

interface RulebookRule {
  rule_id: string;
  citation_id: string;
  section?: string;
  category?: string;
  title: string;
  enforcement_level: string;
  default_audit_severity?: string;
  is_forbidden_or_deprecated?: boolean;
  visual_syntax_triggers?: string[];
  audit_check: string;
  pass_condition?: string;
  fail_condition?: string;
  remediation?: string;
}

interface RulebookDocument {
  standard?: string;
  summary?: {
    total_rules?: number;
  };
  rules: RulebookRule[];
}

interface RulebookDigest {
  standard: AuditStandard;
  rulebookFile: string;
  ruleCount: number;
  citationIds: string[];
  validRuleIds: Set<string>;
  digestText: string;
  systemInstruction: string;
}

interface AuditBoundingBox {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}

interface AuditFindingPayload {
  priority: AuditPriority;
  pageNumber: number;
  location: string;
  description: string;
  impact: string;
  recommendedFix: string;
  asmeCitation?: string;
  unverifiedCitation?: boolean;
  costImpact: boolean;
  category: string;
  auditScope?: AuditFindingScope;
  box_2d?: number[];
}

interface AuditPageImageTileBounds {
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

interface AuditPageImagePayload {
  pageNumber: number;
  mimeType: string;
  data: string;
  tileBounds?: AuditPageImageTileBounds;
}

interface AuditRequestBody {
  fileName?: string;
  pageCount?: number;
  sheetNumber?: number;
  totalPages?: number;
  standard?: string;
  isAssembly?: boolean;
  isWelded?: boolean;
  weldingStandard?: string | null;
  pdfBase64?: string;
  pageImages?: AuditPageImagePayload[];
  reasoningDepth?: 'standard' | 'deep';
  sheet1Summary?: string;
  pageText?: string;
  titleBlockText?: string;
  sheetInput?: SheetTextInput;
  allSheetInputs?: SheetTextInput[];
  mockReplay?: boolean;
}

interface Sheet1SummaryRequestBody {
  fileName?: string;
  totalPages?: number;
  pageText?: string;
  cachedSummaryText?: string;
  pdfBase64?: string;
  pageImages?: AuditPageImagePayload[];
  mockReplay?: boolean;
}

type DatumGeometryType =
  | 'plane'
  | 'cylinder_or_axis'
  | 'width_or_center_plane'
  | 'cone'
  | 'sphere'
  | 'point'
  | 'complex_surface'
  | 'unknown';

interface DefinedDatumInfo {
  label: string;
  geometryType: DatumGeometryType;
  pageNumber: number;
  location?: string;
}

type FcfCharacteristicType =
  | 'position'
  | 'profile_of_a_surface'
  | 'profile_of_a_line'
  | 'perpendicularity'
  | 'parallelism'
  | 'angularity'
  | 'flatness'
  | 'straightness'
  | 'circularity'
  | 'cylindricity'
  | 'circular_runout'
  | 'total_runout'
  | 'concentricity'
  | 'symmetry'
  | 'other';

type FcfFeatureGeometry =
  | 'single_hole_or_pin'
  | 'hole_or_feature_pattern'
  | 'planar_surface'
  | 'cylindrical_surface'
  | 'slot_or_width'
  | 'contoured_or_3d_surface'
  | 'all_over_or_general'
  | 'coaxial_feature'
  | 'other';

type FcfIntent =
  | 'location'
  | 'orientation_only'
  | 'form_only'
  | 'pattern_self_relationship'
  | 'lower_composite_segment';

interface FeatureControlFramePayload {
  characteristic: FcfCharacteristicType;
  pageNumber?: number;
  location?: string;
  datums?: string[];
  featureGeometry?: FcfFeatureGeometry;
  intent?: FcfIntent;
  constraintStatus?: 'sufficient' | 'under_constrained' | 'not_applicable';
  missingConstraintDetail?: string;
  box_2d?: number[];
  boundingBox?: AuditBoundingBox;
}

interface FeatureControlFrameInfo {
  characteristic: FcfCharacteristicType;
  pageNumber: number;
  location: string;
  datums: string[];
  featureGeometry: FcfFeatureGeometry;
  intent: FcfIntent;
  constraintStatus?: 'sufficient' | 'under_constrained' | 'not_applicable';
  missingConstraintDetail?: string;
  boundingBox?: AuditBoundingBox;
}

interface ReconcileFindingInput {
  id: string;
  priority: AuditPriority;
  pageNumber: number;
  location: string;
  description: string;
  impact: string;
  recommendedFix: string;
  asmeCitation?: string;
  unverifiedCitation?: boolean;
  citationStatus?: 'valid' | 'unknown' | 'none';
  source?: 'model' | 'text-layer';
  policyNote?: string;
  costImpact: boolean;
  category: string;
  auditScope?: AuditFindingScope;
  boundingBox?: AuditBoundingBox;
}

interface ReconcileFindingsRequestBody {
  drawingName?: string;
  fileName?: string;
  totalPages?: number;
  standard?: string;
  isAssembly?: boolean;
  isWelded?: boolean;
  weldingStandard?: string | null;
  sheet1Summary?: string;
  findings?: ReconcileFindingInput[];
  suppressedFindings?: SuppressedFinding<ReconcileFindingInput>[];
  definedDatums?: DefinedDatumInfo[];
  featureControlFrames?: FeatureControlFrameInfo[];
  reasoningDepth?: 'standard' | 'deep';
  mockReplay?: boolean;
}

const MODEL_NAME = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
const PRIORITY_ORDER: AuditPriority[] = ['P0', 'P1', 'P2', 'P3'];

function parsePositiveIntEnv(name: string, fallback: number, allowZero = false): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  if (allowZero && parsed === 0) return 0;
  return parsed > 0 ? parsed : fallback;
}

function parseTrustProxyEnv(raw: string | undefined): boolean | number | string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
  return trimmed;
}

const AUDIT_RATE_LIMIT_MAX = parsePositiveIntEnv('AUDIT_RATE_LIMIT_MAX', 60, true);
const AUDIT_RATE_LIMIT_WINDOW_MS = parsePositiveIntEnv('AUDIT_RATE_LIMIT_WINDOW_MS', 60 * 60 * 1000);
const AUDIT_SESSION_TTL_MS = 15 * 60 * 1000;
const MAX_CONCURRENT_AUDITS = parsePositiveIntEnv('MAX_CONCURRENT_AUDITS', 4, true);
const MAX_BENCHMARK_FILES = 500;
const MAX_BENCHMARK_BODY_BYTES = 1024 * 1024;
const ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
);
const SERVER_TOKEN_SECRET = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

interface RateLimitBucket {
  timestamps: number[];
}

function createSlidingWindowLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, RateLimitBucket>();

  return {
    check(key: string): { allowed: boolean; retryAfterSec: number; remaining: number } {
      if (maxRequests <= 0) {
        return { allowed: true, retryAfterSec: 0, remaining: Number.MAX_SAFE_INTEGER };
      }

      const now = Date.now();
      const cutoff = now - windowMs;
      const existing = buckets.get(key);
      const recent = existing ? existing.timestamps.filter((ts) => ts > cutoff) : [];

      if (recent.length >= maxRequests) {
        const oldest = recent[0] ?? now;
        const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
        buckets.set(key, { timestamps: recent });
        return { allowed: false, retryAfterSec, remaining: 0 };
      }

      recent.push(now);
      buckets.set(key, { timestamps: recent });

      // Bound memory growth on long-running public servers
      if (buckets.size > 5000) {
        for (const [bucketKey, bucket] of buckets.entries()) {
          if (bucket.timestamps.every((ts) => ts <= cutoff)) {
            buckets.delete(bucketKey);
          }
        }
      }

      return {
        allowed: true,
        retryAfterSec: 0,
        remaining: Math.max(0, maxRequests - recent.length),
      };
    },
    release(key: string): void {
      if (maxRequests <= 0) return;
      const existing = buckets.get(key);
      if (!existing || existing.timestamps.length === 0) return;
      existing.timestamps.pop();
      if (existing.timestamps.length === 0) {
        buckets.delete(key);
      }
    },
  };
}

const auditRateLimiter = createSlidingWindowLimiter(AUDIT_RATE_LIMIT_MAX, AUDIT_RATE_LIMIT_WINDOW_MS);

function getConfiguredAccessCode(): string {
  return process.env.APP_ACCESS_CODE?.trim() ?? '';
}

function isAccessKeyRequired(): boolean {
  return getConfiguredAccessCode().length > 0;
}

function verifyAccessKeyHeader(candidate: string | undefined, expected: string): boolean {
  if (!candidate) return false;
  const candidateDigest = crypto.createHash('sha256').update(candidate, 'utf8').digest();
  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(candidateDigest, expectedDigest);
}

function requireOptionalAccessKey(req: Request, res: Response): boolean {
  const expected = getConfiguredAccessCode();
  if (!expected) {
    return true;
  }
  const rawHeader = req.headers['x-access-key'];
  const candidate = typeof rawHeader === 'string' ? rawHeader.trim() : undefined;
  if (verifyAccessKeyHeader(candidate, expected)) {
    return true;
  }
  res.status(401).json({ error: 'Access key required', accessKeyRequired: true });
  return false;
}

function extractAuditSessionToken(req: Request): string | undefined {
  const raw = req.headers['x-audit-session'];
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

interface AuditSessionRecord {
  id: string;
  userKey: string;
  totalPages: number;
  expiresAt: number;
  auditedSheets: Set<number>;
  reconciled: boolean;
  hasGeminiResponse: boolean;
  slotReleased: boolean;
}

const auditSessions = new Map<string, AuditSessionRecord>();

function createAuditSession(
  userKey: string,
  totalPages: number,
): { token: string; session: AuditSessionRecord } {
  const now = Date.now();
  if (auditSessions.size > 1000) {
    for (const [id, session] of auditSessions.entries()) {
      if (session.expiresAt <= now) {
        auditSessions.delete(id);
      }
    }
  }

  const auditId = crypto.randomBytes(16).toString('hex');
  const expiresAt = now + AUDIT_SESSION_TTL_MS;
  const session: AuditSessionRecord = {
    id: auditId,
    userKey,
    totalPages: Math.max(1, Math.min(50, Math.floor(totalPages))),
    expiresAt,
    auditedSheets: new Set<number>(),
    reconciled: false,
    hasGeminiResponse: false,
    slotReleased: false,
  };
  auditSessions.set(auditId, session);

  const payload = `as1.${auditId}.${expiresAt}`;
  const sig = crypto
    .createHmac('sha256', SERVER_TOKEN_SECRET)
    .update(payload)
    .digest('base64url');
  return { token: `${payload}.${sig}`, session };
}

function createAuditSessionToken(userKey: string, totalPages: number): string {
  return createAuditSession(userKey, totalPages).token;
}

function releaseSessionSlotIfUnused(session: AuditSessionRecord | null): void {
  if (!session || session.hasGeminiResponse || session.slotReleased) {
    return;
  }
  session.slotReleased = true;
  auditSessions.delete(session.id);
  auditRateLimiter.release(session.userKey);
}

function resolveValidAuditSession(
  token: string | undefined,
  userKey: string,
): AuditSessionRecord | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'as1') return null;

  const auditId = parts[1];
  const expiresAt = Number.parseInt(parts[2], 10);
  if (!auditId || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    if (auditId) auditSessions.delete(auditId);
    return null;
  }

  const payload = `${parts[0]}.${parts[1]}.${parts[2]}`;
  const expectedSig = crypto
    .createHmac('sha256', SERVER_TOKEN_SECRET)
    .update(payload)
    .digest('base64url');
  const providedBuf = Buffer.from(parts[3], 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  const session = auditSessions.get(auditId);
  if (!session || session.expiresAt <= Date.now() || session.userKey !== userKey) {
    return null;
  }

  return session;
}

function consumeAuditSessionSheet(
  token: string | undefined,
  userKey: string,
  sheetNumber: number | undefined,
): AuditSessionRecord | null {
  if (!sheetNumber || sheetNumber < 1) return null;
  const session = resolveValidAuditSession(token, userKey);
  if (!session) return null;
  if (sheetNumber > session.totalPages || session.auditedSheets.has(sheetNumber)) {
    return null;
  }
  session.auditedSheets.add(sheetNumber);
  return session;
}

function consumeAuditSessionReconcile(
  token: string | undefined,
  userKey: string,
): AuditSessionRecord | null {
  const session = resolveValidAuditSession(token, userKey);
  if (!session || session.reconciled) {
    return null;
  }
  session.reconciled = true;
  return session;
}

function formatRateLimitWait(retryAfterSec: number): string {
  if (retryAfterSec >= 60) {
    const mins = Math.ceil(retryAfterSec / 60);
    return `${mins} ${mins === 1 ? 'minute' : 'minutes'}`;
  }
  return `${retryAfterSec} ${retryAfterSec === 1 ? 'second' : 'seconds'}`;
}

function buildAuditRateLimitError(retryAfterSec: number): string {
  const windowHours = AUDIT_RATE_LIMIT_WINDOW_MS / (60 * 60 * 1000);
  const limitLabel =
    windowHours === 1
      ? `${AUDIT_RATE_LIMIT_MAX} ${AUDIT_RATE_LIMIT_MAX === 1 ? 'audit' : 'audits'} per hour`
      : `${AUDIT_RATE_LIMIT_MAX} ${AUDIT_RATE_LIMIT_MAX === 1 ? 'audit' : 'audits'} per ${Math.round(AUDIT_RATE_LIMIT_WINDOW_MS / 60000)} minutes`;
  return `Rate limit reached: each user is limited to ${limitLabel}. Please wait ${formatRateLimitWait(retryAfterSec)} and try again.`;
}

const RULEBOOK_FILES: Record<AuditStandard, string> = {
  'ASME Y14.5-2018': 'src/data/asme-y14.5-2018-audit-rulebook.json',
  'ISO 1101:2017': 'src/data/iso-1101-2017-audit-rulebook.json',
};

const SUPPLEMENTARY_RULEBOOK_FILE = 'src/data/supplementary-drawing-audit-rulebook.json';

const WELDING_RULEBOOK_FILES: Record<WeldingStandard, string> = {
  'AWS A2.4:2007': 'src/data/aws-a2.4-2007-audit-rulebook.json',
  'ISO 2553:2019': 'src/data/iso-2553-2019-audit-rulebook.json',
};

const PRIORITY_HEADINGS: Record<AuditPriority, string> = {
  P0: 'P0 (Critical / Blocker)',
  P1: 'P1 (Major)',
  P2: 'P2 (Minor / Clarity)',
  P3: 'P3 (Suggestion)',
};

function resolveAuditStandard(value: unknown): AuditStandard {
  if (value === 'ISO 1101:2017') {
    return 'ISO 1101:2017';
  }
  return 'ASME Y14.5-2018';
}

function resolveWeldingStandard(value: unknown): WeldingStandard | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  if (normalized === 'AWS' || normalized === 'AWS A2.4:2007' || normalized.startsWith('AWS A2.4')) {
    return 'AWS A2.4:2007';
  }
  if (normalized === 'ISO' || normalized === 'ISO 2553:2019' || normalized.startsWith('ISO 2553')) {
    return 'ISO 2553:2019';
  }
  return null;
}

function buildSystemInstruction(
  standard: AuditStandard,
  ruleCount: number,
  digestText: string,
): string {
  const isIso = standard === 'ISO 1101:2017';
  const citationExample = isIso ? 'ISO-1101-2017 8.2.2.1.3' : 'ASME-Y14.5-2018 6.3.2';
  const p1StandardDetails = isIso
    ? 'ISO 1101:2017 SHALL_MANDATORY standard non-compliance, ISO 8015 Independency Principle / missing Ⓔ envelope risks, deprecated/former Annex A practices (LE, NC, from-to →, UZ brackets, missing conical roundness direction feature, bare all-around without SZ/CZ/UF, centerline attachments), wrong material callouts, or missing tolerances'
    : 'ASME Y14.5-2018 SHALL_MANDATORY standard non-compliance, deprecated symbols (concentricity/symmetry), wrong material callouts, or missing tolerances';
  const standardDomainLabel = isIso ? 'ISO GPS (ISO 1101:2017)' : 'GD&T (ASME Y14.5-2018)';

  return `Role: You are a meticulous Senior Mechanical Engineer conducting a formal manufacturing design review.
Evaluate the provided engineering drawing(s) against the complete ${standard} Drawing Audit Rulebook included below.

Task:
- Inspect the engineering drawing(s) thoroughly for content, clarity, accuracy, manufacturability (DFM), inspection feasibility, and design intent.
- Judge every design and tolerancing choice against ${standardDomainLabel} fundamentals and the ${standard} rulebook.
- Datum Definition & FCF Constraint Verification (MANDATORY):
  * Inventory EVERY Datum Feature Symbol and Datum Target defined on the drawing in the definedDatums array (with its geometryType), and inventory EVERY visible Feature Control Frame / tolerance indicator in the featureControlFrames array.
  * Verify that EVERY datum letter referenced in ANY feature control frame (including each letter in common datums such as A-B) is explicitly defined as a Datum Feature Symbol or Datum Target on the drawing (or in Sheet 1 Context on continuation sheets). Flag any undefined datum reference as P1 under category "GD&T Compliance".
  * Verify that EVERY Position (⌖), Profile of a Surface (⌓), and Profile of a Line (⌒) callout references enough datums to constrain the feature's required degrees of freedom (translations and rotations) — excluding valid form-only profiles without datums, orientation-only refinements (such as >< or lower composite orientation segments), coaxial position referencing a cylindrical datum axis, single-plane parallel profiles, or datumless pattern-to-pattern self-relationships. Flag any under-constrained Position or Profile callout as P1 under category "GD&T Compliance".
- Explicitly flag high-impact-on-price design choices (e.g. overly tight non-functional tolerances, deep small-radius internal pockets, tight surface finishes where unnecessary, over-constrained datum schemes, non-standard hole/thread callouts, unnecessary secondary setups, or exotic callouts) by setting costImpact=true and explaining the cost driver clearly in the impact field.

Context:
- These drawings are intended for manufacturing and shop-floor fabrication/inspection.
- Be concrete, technical, and strictly grounded in what is actually visible on the drawing. Cite exact dimensions, datum letters, tolerance indicators / feature control frames, view labels, sheet numbers, zones, and ${standard} clauses when applicable.
- Do not invent features that are not present on the drawing. If the uploaded document is missing essential manufacturing data (such as material, finish, title block, units, standard reference, or views), flag those omissions accurately.

Priority Definitions (classify every finding strictly by these definitions):
- P0 (Critical / Blocker): Fatal flaws. Safety risks, impossible geometry, un-manufacturable features, or missing critical dimensions that prevent fabrication.
- P1 (Major): Functional risks. GD&T / ISO GPS errors, ${p1StandardDetails}.
- P2 (Minor / Clarity): Confusing layouts, overlapping lines, poor dimension placement, SHOULD_RECOMMENDED drafting gaps, or missing non-blocking title block info.
- P3 (Suggestion): Best practice improvements, drafting standards cleanup, DFM cost-reduction suggestions, or aesthetic cleanup.
Use a rule's default severity unless the drawing shows a concrete reason to raise or lower it. When a PASS condition is met, do not report the rule.

Finding Structure Requirements:
- Every finding MUST provide:
  - location: Specific [Location/View/Zone] (e.g., "Sheet 1, Front View, Zone B2", "Title Block", "General Notes", "Section A-A").
  - description: Precise description of the issue.
  - impact: Concrete manufacturing, functional, inspection, or cost impact if not fixed.
  - recommendedFix: Specific, actionable engineering or drafting fix.
  - pageNumber: 1-indexed sheet/page number where the issue occurs.
  - asmeCitation: Exact clause ID from the rulebook below (e.g., "${citationExample}") if a standard rule applies, or empty string "" for general DFM/cost/drafting findings.
  - costImpact: true if the issue or design choice has a high impact on manufacturing price/cost, else false.
  - category: One of "GD&T Compliance", "Manufacturability & Cost", "Dimensions & Tolerances", "Clarity & Title Block", "Design Intent", "BOM & Assembly", "Welding Compliance".
  - auditScope: Set to "gdt" for all GD&T/ISO GPS, dimensional, tolerance, DFM, title block, and BOM/assembly findings. Set to "welding" ONLY when the Welding Standard Audit rulebook is active and the finding pertains to a welding, brazing, or NDE symbol/specification.
  - box_2d: Tight normalized bounding box [ymin, xmin, ymax, xmax] as integers on a 0 to 1000 scale relative to the unrotated referenced page (0,0 = top-left; 1000,1000 = bottom-right) pinpointing the exact dimension, feature control frame, datum symbol, view feature, note, or title block cell where this issue occurs. If an expected element is missing (e.g., missing title block entry or missing datum on a view), tightly box the title block cell or view area where it belongs. Return [] ONLY if the finding truly applies globally to the entire sheet with no localized region.
- After completing the findings array, write executive_summary as a single, clean, readable paragraph (2-4 sentences, plain prose with NO bullet points or line breaks) summarizing the exact findings you just detected—its claims, severity breakdown, and total count must strictly match the itemized findings array.

=== ${standard} AUDIT RULEBOOK (${ruleCount} RULES) ===
${digestText}
=== END RULEBOOK ===`;
}

function isCitationInRulebooks(
  citation: string,
  base: RulebookDigest,
  welding: WeldingRulebookDigest | null,
): boolean {
  return isCitationInRulebookSets(citation, base.validRuleIds, welding?.validRuleIds ?? null);
}

function loadSupplementaryRules(): RulebookRule[] {
  const suppPath = path.resolve(process.cwd(), SUPPLEMENTARY_RULEBOOK_FILE);
  if (!fs.existsSync(suppPath)) {
    return [];
  }
  const raw = fs.readFileSync(suppPath, 'utf-8');
  const parsed = JSON.parse(raw) as RulebookDocument;
  return Array.isArray(parsed.rules) ? parsed.rules : [];
}

const SUPPLEMENTARY_RULES: RulebookRule[] = loadSupplementaryRules();

function filterSupplementaryRulesForStandard(
  standard: AuditStandard,
  rules: RulebookRule[],
): RulebookRule[] {
  if (standard === 'ISO 1101:2017') {
    return rules.filter((r) => r.citation_id.startsWith('ISO-'));
  }
  return rules.filter(
    (r) =>
      r.citation_id.startsWith('ASME-') ||
      r.citation_id.startsWith('ISO-965-1') ||
      r.citation_id === 'ISO-2768-1-1989 1',
  );
}

function formatRuleDecisionFields(r: RulebookRule): string {
  const passCondition = r.pass_condition ? ` | PASS if: ${r.pass_condition}` : '';
  const failCondition = r.fail_condition ? ` | FAIL if: ${r.fail_condition}` : '';
  const defaultSeverity = r.default_audit_severity
    ? ` | Default severity: ${r.default_audit_severity}`
    : '';
  return `${passCondition}${failCondition}${defaultSeverity}`;
}

// Load and compact both audit rulebooks (plus standard-filtered supplementary surface texture, general tolerance, and thread rules) once at server startup
function loadRulebookDigest(standard: AuditStandard): RulebookDigest {
  const rulebookFile = RULEBOOK_FILES[standard];
  const rulebookPath = path.resolve(process.cwd(), rulebookFile);
  const raw = fs.readFileSync(rulebookPath, 'utf-8');
  const parsed = JSON.parse(raw) as RulebookDocument;
  const baseRules = Array.isArray(parsed.rules) ? parsed.rules : [];
  const filteredSupplementary = filterSupplementaryRulesForStandard(standard, SUPPLEMENTARY_RULES);
  const allRules = [...baseRules, ...filteredSupplementary];

  const compactLines = allRules.map((r) => {
    const forbiddenTag = r.is_forbidden_or_deprecated ? ' [FORBIDDEN/DEPRECATED]' : '';
    const decisionFields = formatRuleDecisionFields(r);
    const triggers =
      Array.isArray(r.visual_syntax_triggers) && r.visual_syntax_triggers.length > 0
        ? ` | Triggers: ${r.visual_syntax_triggers.join(', ')}`
        : '';
    const remediation = r.remediation ? ` | Fix: ${r.remediation}` : '';
    return `[${r.citation_id}] (${r.enforcement_level}${forbiddenTag}) ${r.title}: ${r.audit_check}${decisionFields}${triggers}${remediation}`;
  });

  const digestText = compactLines.join('\n');

  return {
    standard,
    rulebookFile,
    ruleCount: allRules.length,
    citationIds: allRules.map((r) => r.citation_id),
    validRuleIds: buildValidRuleIdSet(allRules),
    digestText,
    systemInstruction: buildSystemInstruction(standard, allRules.length, digestText),
  };
}

const RULEBOOKS: Record<AuditStandard, RulebookDigest> = {
  'ASME Y14.5-2018': loadRulebookDigest('ASME Y14.5-2018'),
  'ISO 1101:2017': loadRulebookDigest('ISO 1101:2017'),
};

interface WeldingRulebookDigest {
  standard: WeldingStandard;
  rulebookFile: string;
  ruleCount: number;
  citationIds: string[];
  validRuleIds: Set<string>;
  digestText: string;
}

function loadWeldingRulebookDigest(standard: WeldingStandard): WeldingRulebookDigest {
  const file = WELDING_RULEBOOK_FILES[standard];
  const rulebookPath = path.resolve(process.cwd(), file);
  const raw = fs.readFileSync(rulebookPath, 'utf-8');
  const parsed = JSON.parse(raw) as RulebookDocument;
  const rules = Array.isArray(parsed.rules) ? parsed.rules : [];

  const compactLines = rules.map((r) => {
    const forbiddenTag = r.is_forbidden_or_deprecated ? ' [FORBIDDEN/DEPRECATED]' : '';
    const decisionFields = formatRuleDecisionFields(r);
    const remediation = r.remediation ? ` | Fix: ${r.remediation}` : '';
    return `[${r.citation_id}] (${r.enforcement_level}${forbiddenTag}) ${r.title}: ${r.audit_check}${decisionFields}${remediation}`;
  });

  return {
    standard,
    rulebookFile: file,
    ruleCount: rules.length,
    citationIds: rules.map((r) => r.citation_id),
    validRuleIds: buildValidRuleIdSet(rules),
    digestText: compactLines.join('\n'),
  };
}

const WELDING_RULEBOOKS: Record<WeldingStandard, WeldingRulebookDigest> = {
  'AWS A2.4:2007': loadWeldingRulebookDigest('AWS A2.4:2007'),
  'ISO 2553:2019': loadWeldingRulebookDigest('ISO 2553:2019'),
};

function sanitizeSheetTextInput(raw: unknown, fallbackPageNumber: number): SheetTextInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.items)) return null;
  const pageNumber =
    typeof obj.pageNumber === 'number' && Number.isFinite(obj.pageNumber) && obj.pageNumber >= 1
      ? Math.floor(obj.pageNumber)
      : fallbackPageNumber;
  const widthPt =
    typeof obj.widthPt === 'number' && Number.isFinite(obj.widthPt) && obj.widthPt >= 0
      ? obj.widthPt
      : 0;
  const heightPt =
    typeof obj.heightPt === 'number' && Number.isFinite(obj.heightPt) && obj.heightPt >= 0
      ? obj.heightPt
      : 0;
  const items = obj.items.filter((item): item is string => typeof item === 'string');
  return { pageNumber, widthPt, heightPt, items };
}

function resolveRequestSheetFacts(
  body: AuditRequestBody,
  sheetNumber: number | undefined,
  totalPages: number,
): { facts: SheetFacts | null; allFacts: SheetFacts[] | null } {
  const sanitizedInput = sanitizeSheetTextInput(body.sheetInput, sheetNumber ?? 1);
  if (!sanitizedInput) {
    return { facts: null, allFacts: null };
  }
  const sanitizedAll = Array.isArray(body.allSheetInputs)
    ? body.allSheetInputs
        .map((item, idx) => sanitizeSheetTextInput(item, idx + 1))
        .filter((item): item is SheetTextInput => item !== null)
    : [];

  if (totalPages > 1 && sanitizedAll.length > 0) {
    const merged = applyDocumentLevelFacts(sanitizedAll.map((input) => extractSheetFacts(input)));
    const current =
      merged.find((p) => p.pageNumber === sanitizedInput.pageNumber) ??
      extractSheetFacts(sanitizedInput);
    return { facts: current, allFacts: merged };
  }

  const single = extractSheetFacts(sanitizedInput);
  return { facts: single, allFacts: [single] };
}

function appendTextPolicySummaryNote(
  summary: string,
  beforeFindings: Array<{ id: string; priority: AuditPriority }>,
  afterPolicyFindings: Array<{ id: string; priority: AuditPriority }>,
  suppressedCount: number,
  addedCount: number,
  finalFindings: Array<{ priority: AuditPriority }>,
): string {
  const beforePriorityById = new Map<string, AuditPriority>();
  for (const f of beforeFindings) {
    beforePriorityById.set(f.id, f.priority);
  }
  let loweredCount = 0;
  for (const f of afterPolicyFindings) {
    const prev = beforePriorityById.get(f.id);
    if (prev && prev !== f.priority) {
      loweredCount += 1;
    }
  }
  if (suppressedCount === 0 && loweredCount === 0 && addedCount === 0) {
    return summary;
  }
  const counts: Record<AuditPriority, number> = { P0: 0, P1: 0, P2: 0, P3: 0 };
  for (const f of finalFindings) {
    counts[f.priority] += 1;
  }
  const note = `Automatic text checks then removed ${suppressedCount}, lowered ${loweredCount} and added ${addedCount} findings; final count: P0 ${counts.P0}, P1 ${counts.P1}, P2 ${counts.P2}, P3 ${counts.P3}.`;
  const trimmed = summary.trim();
  if (!trimmed) return note;
  const separator = /[.!?]$/.test(trimmed) ? ' ' : '. ';
  return `${trimmed}${separator}${note}`;
}

const ASSEMBLY_BOM_AUDIT_INSTRUCTIONS = `=== ASSEMBLY DRAWING & BOM-TO-BALLOON VERIFICATION (ACTIVE) ===
The user indicated that this drawing represents an ASSEMBLY. In addition to the base GD&T/GPS audit, you MUST thoroughly verify:
- Bill of Materials (BOM) / Parts List vs. Drawing Balloons Quantity Parity:
  * Cross-check EVERY item number and quantity listed in the BOM / Parts List against the item balloons (and quantity multipliers such as "2X", "4 PLCS", repeated balloons, or quantity notes) shown across all views.
  * Flag any BOM item missing a balloon on the views, any view balloon missing from the BOM, or any mismatch between the BOM quantity and the total ballooned/depicted component count on the views (flag quantity mismatches as P0 or P1 under category "BOM & Assembly", auditScope "gdt").
  * Flag missing or incomplete BOM columns (Item Number, Qty, Part Number, Description, Material/Hardware spec) if a parts list is omitted or incomplete.
- Fastened/mating joint clarity (bolt/fastener callouts, hardware stack-up, torque specs where required, interface/envelope dimensions, and post-assembly notes).`;

function buildNonWeldedAssemblySystemInstruction(base: RulebookDigest): string {
  return `${base.systemInstruction}

${ASSEMBLY_BOM_AUDIT_INSTRUCTIONS}
- This assembly is NOT welded. Do NOT apply welding standard rules unless an unexpected weld callout creates a contradiction. Set auditScope="gdt" for all findings.`;
}

function buildWeldedAssemblySystemInstruction(
  base: RulebookDigest,
  welding: WeldingRulebookDigest,
): string {
  const weldCitationExample =
    welding.standard === 'ISO 2553:2019' ? 'ISO-2553-2019 5.5.1' : 'AWS-A2.4-2007 5.3';

  return `${base.systemInstruction}

${ASSEMBLY_BOM_AUDIT_INSTRUCTIONS}

=== WELDING STANDARD AUDIT MODE (ACTIVE: ${welding.standard}) ===
This assembly IS WELDED and uses ${welding.standard} welding representation.
- Inspect EVERY visible welding, brazing, and NDE symbol, reference line, arrow-side/other-side placement, elementary/supplementary symbol orientation, size/leg/throat prefix, length/pitch syntax, process/NDE designator, contour/finishing indicator, and weld note against the complete ${welding.standard} Welding Audit Rulebook (${welding.ruleCount} rules) below.
- CRITICAL OUTPUT CLASSIFICATION:
  * For EVERY finding related to welding, brazing, or NDE symbols, callouts, weld notes, or ${welding.standard} rules:
    - Set auditScope to "welding"
    - Set category to "Welding Compliance"
    - Cite the exact ${welding.standard} rule citation_id in asmeCitation (e.g., "${weldCitationExample}")
  * For ALL GD&T/ISO GPS, dimensional, tolerance, DFM, title block, and BOM/balloon findings:
    - Set auditScope to "gdt"
    - Cite the exact ${base.standard} clause ID in asmeCitation when applicable (or "" for general DFM/BOM findings).

=== ${welding.standard} WELDING AUDIT RULEBOOK (${welding.ruleCount} RULES) ===
${welding.digestText}
=== END WELDING RULEBOOK ===`;
}

const AUDIT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    drawingName: {
      type: Type.STRING,
      description: 'Drawing title, part number, or file name observed on the drawing.',
    },
    definedDatums: {
      type: Type.ARRAY,
      description:
        'Inventory of every Datum Feature Symbol and Datum Target set explicitly defined on this sheet (empty array if none defined on this sheet).',
      items: {
        type: Type.OBJECT,
        properties: {
          label: {
            type: Type.STRING,
            description: 'Uppercase datum letter (e.g., "A", "B", "C", "AA"). For datum targets like A1/A2/A3, record the datum letter "A".',
          },
          geometryType: {
            type: Type.STRING,
            enum: [
              'plane',
              'cylinder_or_axis',
              'width_or_center_plane',
              'cone',
              'sphere',
              'point',
              'complex_surface',
              'unknown',
            ],
            description: 'Geometric type of the datum feature (e.g., plane, cylinder_or_axis, width_or_center_plane).',
          },
          pageNumber: {
            type: Type.INTEGER,
            description: '1-indexed sheet number where the datum symbol or target is defined.',
          },
          location: {
            type: Type.STRING,
            description: 'View or zone where the datum symbol is attached.',
          },
        },
        required: ['label', 'geometryType', 'pageNumber', 'location'],
      },
    },
    featureControlFrames: {
      type: Type.ARRAY,
      description:
        'Inventory of every Feature Control Frame / geometric tolerance indicator visible on this sheet (empty array if none).',
      items: {
        type: Type.OBJECT,
        properties: {
          characteristic: {
            type: Type.STRING,
            enum: [
              'position',
              'profile_of_a_surface',
              'profile_of_a_line',
              'perpendicularity',
              'parallelism',
              'angularity',
              'flatness',
              'straightness',
              'circularity',
              'cylindricity',
              'circular_runout',
              'total_runout',
              'concentricity',
              'symmetry',
              'other',
            ],
            description: 'Geometric characteristic symbol in the first compartment of the FCF.',
          },
          pageNumber: {
            type: Type.INTEGER,
            description: '1-indexed sheet number where the FCF appears.',
          },
          location: {
            type: Type.STRING,
            description: 'View, note, or drawing zone where the FCF appears.',
          },
          datums: {
            type: Type.ARRAY,
            description:
              'Ordered list of datum references in the FCF datum compartments from primary to tertiary (e.g., ["A", "B", "C"] or ["A-B", "C"]), or [] if no datums are referenced.',
            items: {
              type: Type.STRING,
            },
          },
          featureGeometry: {
            type: Type.STRING,
            enum: [
              'single_hole_or_pin',
              'hole_or_feature_pattern',
              'planar_surface',
              'cylindrical_surface',
              'slot_or_width',
              'contoured_or_3d_surface',
              'all_over_or_general',
              'coaxial_feature',
              'other',
            ],
            description: 'Type of feature controlled by this FCF.',
          },
          intent: {
            type: Type.STRING,
            enum: [
              'location',
              'orientation_only',
              'form_only',
              'pattern_self_relationship',
              'lower_composite_segment',
            ],
            description:
              'Control intent of this FCF segment: "location" for locating position/profile, "orientation_only" for orientation tolerances or >< refinements, "form_only" for datumless form/profile, "pattern_self_relationship" for datumless pattern-to-pattern/coaxial position, or "lower_composite_segment" for lower composite FCF rows.',
          },
          constraintStatus: {
            type: Type.STRING,
            enum: ['sufficient', 'under_constrained', 'not_applicable'],
            description:
              'For Position and Profile callouts: "sufficient" if the referenced datums constrain all required DOFs for the feature, "under_constrained" if required translations or rotations remain unconstrained, or "not_applicable" for non-Position/Profile or valid form-only/pattern-only controls.',
          },
          missingConstraintDetail: {
            type: Type.STRING,
            description:
              'If constraintStatus is "under_constrained", briefly state which degrees of freedom or datums are missing (e.g., "missing secondary/tertiary datums to constrain X/Y translation and rotation"), else empty string "".',
          },
          box_2d: {
            type: Type.ARRAY,
            description:
              'Tight normalized 0-1000 bounding box [ymin, xmin, ymax, xmax] locating this FCF on the page, or [].',
            items: {
              type: Type.INTEGER,
            },
          },
        },
        required: [
          'characteristic',
          'pageNumber',
          'location',
          'datums',
          'featureGeometry',
          'intent',
          'constraintStatus',
          'missingConstraintDetail',
          'box_2d',
        ],
      },
    },
    findings: {
      type: Type.ARRAY,
      description: 'Exhaustive list of actionable design review findings sorted from P0 to P3.',
      items: {
        type: Type.OBJECT,
        properties: {
          priority: {
            type: Type.STRING,
            enum: ['P0', 'P1', 'P2', 'P3'],
            description: 'Severity level: P0 (Critical/Blocker), P1 (Major), P2 (Minor/Clarity), P3 (Suggestion).',
          },
          pageNumber: {
            type: Type.INTEGER,
            description: '1-indexed sheet or page number where the finding is located.',
          },
          location: {
            type: Type.STRING,
            description: 'Specific location, view, section, note number, or drawing zone (e.g. "Front View, Zone B3").',
          },
          description: {
            type: Type.STRING,
            description: 'Clear technical description of the issue observed on the drawing.',
          },
          impact: {
            type: Type.STRING,
            description: 'Concrete impact on fabrication, function, inspection, safety, or manufacturing cost if not fixed.',
          },
          recommendedFix: {
            type: Type.STRING,
            description: 'Actionable engineering or drafting fix to resolve the issue.',
          },
          asmeCitation: {
            type: Type.STRING,
            description:
              'Exact clause citation from the active standard rulebook(s) (ASME-Y14.5-2018, ISO-1101-2017, ASME-Y14.36-2018, ISO-21920-1-2021, ISO-2768-1-1989, ISO-2768-2-1989, ISO-22081-2021, ASME-Y14.6-2001, ASME-B1.1-2019, ISO-6410-1-1993, ISO-965-1-2013, AWS-A2.4-2007, or ISO-2553-2019) if applicable, otherwise empty string.',
          },
          costImpact: {
            type: Type.BOOLEAN,
            description: 'True if this finding flags a high-impact-on-price design or tolerancing choice.',
          },
          category: {
            type: Type.STRING,
            enum: [
              'GD&T Compliance',
              'Manufacturability & Cost',
              'Dimensions & Tolerances',
              'Clarity & Title Block',
              'Design Intent',
              'BOM & Assembly',
              'Welding Compliance',
            ],
            description: 'Primary engineering review domain for this finding.',
          },
          auditScope: {
            type: Type.STRING,
            enum: ['gdt', 'welding'],
            description:
              'Use "welding" for welding/brazing/NDE standard audit findings when a welding rulebook is active, and "gdt" for all GD&T, dimensional, DFM, title block, and BOM/assembly findings.',
          },
          box_2d: {
            type: Type.ARRAY,
            description:
              'Tight normalized 0-1000 bounding box [ymin, xmin, ymax, xmax] locating the issue on the page (0,0 = top-left; 1000,1000 = bottom-right), or [] if strictly whole-sheet global.',
            items: {
              type: Type.INTEGER,
            },
          },
        },
        required: [
          'priority',
          'pageNumber',
          'location',
          'description',
          'impact',
          'recommendedFix',
          'asmeCitation',
          'costImpact',
          'category',
          'auditScope',
          'box_2d',
        ],
      },
    },
    executive_summary: {
      type: Type.STRING,
      description:
        'A single, clean, readable prose paragraph (2-4 sentences, no bullet points or newlines) generated AFTER the findings array, accurately summarizing the exact findings just detected, their manufacturing/compliance impact, and overall drawing readiness so every claim matches the itemized findings count and details.',
    },
  },
  propertyOrdering: [
    'drawingName',
    'definedDatums',
    'featureControlFrames',
    'findings',
    'executive_summary',
  ],
  required: [
    'drawingName',
    'definedDatums',
    'featureControlFrames',
    'findings',
    'executive_summary',
  ],
};

const SHEET1_SUMMARY_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    titleBlock: {
      type: Type.STRING,
      description:
        'Concise summary of all title block fields present on Sheet 1 (drawing title, part number, revision, drawing number, standard, units, projection, material, weight, scale, sheet count, dates, approvals).',
    },
    definedDatums: {
      type: Type.STRING,
      description:
        'List of every datum feature symbol and datum target explicitly defined on Sheet 1 (e.g., Datum A, B, C and what features they attach to), or "None defined on Sheet 1".',
    },
    generalNotes: {
      type: Type.STRING,
      description:
        'Concise summary of all general/numbered notes, material/finish/process specs, and CAD model references on Sheet 1, or "None on Sheet 1".',
    },
    defaultTolerances: {
      type: Type.STRING,
      description:
        'All default/unspecified tolerances defined on Sheet 1 (title block tolerance table, general linear/angular/radius tolerances, ISO 2768, or general profile callout), or "None defined on Sheet 1".',
    },
  },
  propertyOrdering: ['titleBlock', 'definedDatums', 'generalNotes', 'defaultTolerances'],
  required: ['titleBlock', 'definedDatums', 'generalNotes', 'defaultTolerances'],
};

const RECONCILE_FINDINGS_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    keepIds: {
      type: Type.ARRAY,
      description:
        'Ordered list of original finding IDs to keep after removing duplicate issues and dropping any finding that contradicts Sheet 1 context or another more accurate finding.',
      items: {
        type: Type.STRING,
      },
    },
    updates: {
      type: Type.ARRAY,
      description:
        'Optional refinements ONLY for kept findings whose location, description, impact, recommendedFix, or priority should be clarified when merging cross-sheet duplicates.',
      items: {
        type: Type.OBJECT,
        properties: {
          id: {
            type: Type.STRING,
            description: 'Exact original finding ID being updated (must appear in keepIds).',
          },
          priority: {
            type: Type.STRING,
            enum: ['P0', 'P1', 'P2', 'P3'],
            description: 'Optional updated severity level if reconciliation resolves a severity mismatch.',
          },
          location: {
            type: Type.STRING,
            description: 'Optional updated location referencing all affected sheets/views.',
          },
          description: {
            type: Type.STRING,
            description: 'Optional clarified description.',
          },
          impact: {
            type: Type.STRING,
            description: 'Optional clarified impact.',
          },
          recommendedFix: {
            type: Type.STRING,
            description: 'Optional clarified recommended fix.',
          },
        },
        required: ['id'],
      },
    },
    executive_summary: {
      type: Type.STRING,
      description:
        'A single clean prose paragraph (2-4 sentences, no bullet points or newlines) generated AFTER keepIds and updates, accurately summarizing the final deduplicated, contradiction-free findings across all drawing sheets.',
    },
  },
  propertyOrdering: ['keepIds', 'updates', 'executive_summary'],
  required: ['keepIds', 'updates', 'executive_summary'],
};

function appendMarkdownPrioritySections(lines: string[], findings: AuditFindingPayload[]): void {
  for (const priority of PRIORITY_ORDER) {
    const items = findings.filter((item) => item.priority === priority);
    lines.push('', `### ${PRIORITY_HEADINGS[priority]}`);
    if (items.length === 0) {
      lines.push('- None identified.');
    } else {
      for (const item of items) {
        const citationSuffix = item.unverifiedCitation
          ? ' (unverified citation)'
          : item.asmeCitation?.trim()
            ? ` (${item.asmeCitation.trim()})`
            : '';
        const costPrefix = item.costImpact ? '[High Cost Impact] ' : '';
        lines.push(
          `- **${item.location}:** ${costPrefix}${item.description}${citationSuffix} -> ${item.impact} -> ${item.recommendedFix}`,
        );
      }
    }
  }
}

function formatMarkdownReport(
  drawingName: string,
  executiveSummary: string,
  findings: AuditFindingPayload[],
  weldingStandard?: WeldingStandard | null,
): string {
  const verdict = getExecutiveVerdict(findings);
  const weldingFindings = findings.filter((item) => item.auditScope === 'welding');
  const includeWeldingSection = Boolean(weldingStandard) || weldingFindings.length > 0;

  const lines: string[] = [
    `# Drawing: ${drawingName}`,
    '',
    `**Verdict:** ${verdict.label}`,
    '',
    `**Executive Assessment:** ${normalizeSingleParagraph(executiveSummary)}`,
    '',
    '## Actionable Findings',
  ];

  if (!includeWeldingSection) {
    appendMarkdownPrioritySections(lines, findings);
    return lines.join('\n');
  }

  const gdtFindings = findings.filter((item) => item.auditScope !== 'welding');
  appendMarkdownPrioritySections(lines, gdtFindings);

  lines.push('', '## Welding standard Audit');
  if (weldingStandard) {
    lines.push('', `**Welding Standard:** ${weldingStandard}`);
  }
  appendMarkdownPrioritySections(lines, weldingFindings);

  return lines.join('\n');
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Set GEMINI_API_KEY in your server environment (or Settings > Secrets in AI Studio).',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isTransientError(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : '';
  return msg.includes('timeout') || msg.includes('econnreset') || msg.includes('unavailable');
}

async function generateAuditWithRetry(
  ai: GoogleGenAI,
  parts: Part[],
  thinkingLevel: ThinkingLevel,
  systemInstruction: string,
) {
  const maxAttempts = 3;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await ai.models.generateContent({
        model: MODEL_NAME,
        contents: { parts },
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: AUDIT_RESPONSE_SCHEMA,
          seed: 42,
          thinkingConfig: { thinkingLevel },
        },
      });
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts && isTransientError(err)) {
        const delayMs = 800 * Math.pow(2, attempt - 1);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw err;
    }
  }

  throw lastError;
}

async function generateStructuredJsonWithRetry(
  ai: GoogleGenAI,
  parts: Array<
    | { inlineData: { mimeType: string; data: string } }
    | { text: string }
  >,
  thinkingLevel: ThinkingLevel,
  systemInstruction: string,
  responseSchema: Schema,
) {
  const maxAttempts = 3;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await ai.models.generateContent({
        model: MODEL_NAME,
        contents: { parts },
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema,
          seed: 42,
          thinkingConfig: { thinkingLevel },
        },
      });
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts && isTransientError(err)) {
        const delayMs = 800 * Math.pow(2, attempt - 1);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw err;
    }
  }

  throw lastError;
}

function extractAndLogUsageMetadata(
  response: {
    usageMetadata?: {
      promptTokenCount?: number;
      cachedContentTokenCount?: number;
      thoughtsTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
    };
  },
  context: {
    route: string;
    fileName: string;
    sheet: string | number;
    durationMs: number;
  },
): AuditUsageSummary {
  const meta = response.usageMetadata;
  const promptTokenCount =
    typeof meta?.promptTokenCount === 'number' && Number.isFinite(meta.promptTokenCount)
      ? Math.max(0, Math.floor(meta.promptTokenCount))
      : 0;
  const cachedContentTokenCount =
    typeof meta?.cachedContentTokenCount === 'number' &&
    Number.isFinite(meta.cachedContentTokenCount)
      ? Math.max(0, Math.floor(meta.cachedContentTokenCount))
      : 0;
  const thoughtsTokenCount =
    typeof meta?.thoughtsTokenCount === 'number' && Number.isFinite(meta.thoughtsTokenCount)
      ? Math.max(0, Math.floor(meta.thoughtsTokenCount))
      : 0;
  const candidatesTokenCount =
    typeof meta?.candidatesTokenCount === 'number' && Number.isFinite(meta.candidatesTokenCount)
      ? Math.max(0, Math.floor(meta.candidatesTokenCount))
      : 0;
  const totalTokenCount =
    typeof meta?.totalTokenCount === 'number' && Number.isFinite(meta.totalTokenCount)
      ? Math.max(0, Math.floor(meta.totalTokenCount))
      : promptTokenCount + thoughtsTokenCount + candidatesTokenCount;

  console.log(
    `[Drawing Audit Usage] route=${context.route} file="${context.fileName}" sheet=${context.sheet} promptTokenCount=${promptTokenCount} cachedContentTokenCount=${cachedContentTokenCount} thoughtsTokenCount=${thoughtsTokenCount} candidatesTokenCount=${candidatesTokenCount} totalTokenCount=${totalTokenCount} durationMs=${Math.max(0, Math.round(context.durationMs))}`,
  );

  return {
    promptTokens: promptTokenCount,
    cachedTokens: cachedContentTokenCount,
    thoughtsTokens: thoughtsTokenCount,
    outputTokens: candidatesTokenCount,
    totalTokens: totalTokenCount,
    calls: 1,
  };
}

function sanitizeUsageSummary(raw: unknown): AuditUsageSummary | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rec = raw as Record<string, unknown>;
  const toInt = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
  const usage: AuditUsageSummary = {
    promptTokens: toInt(rec.promptTokens),
    cachedTokens: toInt(rec.cachedTokens),
    thoughtsTokens: toInt(rec.thoughtsTokens),
    outputTokens: toInt(rec.outputTokens),
    totalTokens: toInt(rec.totalTokens),
    calls: toInt(rec.calls),
  };
  return usage;
}

function extractApiError(err: unknown): { status: number; message: string } {
  const rawStatus = (err as { status?: number })?.status;
  const rawMessage = err instanceof Error ? err.message : 'Drawing analysis failed unexpectedly.';
  const upper = rawMessage.toUpperCase();

  if (rawStatus === 403 || upper.includes('PERMISSION_DENIED') || upper.includes('API_KEY_INVALID')) {
    return {
      status: 403,
      message:
        'The server Gemini API key was rejected or lacks permission. Please verify GEMINI_API_KEY in your server configuration.',
    };
  }
  if (rawStatus === 402 || upper.includes('PREPAYMENT CREDITS ARE DEPLETED')) {
    return {
      status: 402,
      message:
        'Gemini API prepayment credits are depleted. Add funds in AI Studio Billing (https://aistudio.google.com/billing) or update GEMINI_API_KEY to a funded project.',
    };
  }
  if (rawStatus === 429 || upper.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      message:
        'Gemini API rate limit or quota was reached. Please retry in a moment or verify your server billing and quota settings.',
    };
  }
  if (rawStatus === 400 || upper.includes('INVALID_ARGUMENT')) {
    return {
      status: 400,
      message: `The drawing could not be processed by Gemini: ${rawMessage}`,
    };
  }
  if (rawStatus === 404 || upper.includes('NOT_FOUND')) {
    return {
      status: 404,
      message: `The configured Gemini model ("${MODEL_NAME}") was not found or is unavailable for this API key.`,
    };
  }
  if (rawMessage.includes('GEMINI_API_KEY is not configured')) {
    return { status: 500, message: rawMessage };
  }

  return {
    status: typeof rawStatus === 'number' && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 502,
    message: rawMessage,
  };
}

const MAX_EXTRACTED_PAGE_TEXT_CHARS = 40_000;

function sanitizeExtractedPageText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed.length > MAX_EXTRACTED_PAGE_TEXT_CHARS
    ? `${trimmed.slice(0, MAX_EXTRACTED_PAGE_TEXT_CHARS)}\n[Truncated]`
    : trimmed;
}

const TITLE_BLOCK_PLACEHOLDER_RE =
  /^(?:\[\*\]|\[[^\]]+\]|-+|_+|\.+|tbd|n\/?a|none|not\s+specified|x{3,}|see\s+(?:notes?|bom|ca|sheet)|unknown)$/i;

const TITLE_BLOCK_LABEL_WORDS_RE =
  /^(?:title|part|number|no|dwg|drawing|document|size|scale|sheet|date|revision|major|rev|material|weight|drawn|checked|approved|approval|description|responsible|projection|tolerance|standard|units|mass|name|qty|quantity|item|by|of|to|in|on|or|is|as|at)$/i;

function isMeaningfulFieldValue(raw: string): boolean {
  const cleaned = raw.trim().replace(/^[:=#-]+/, '').trim();
  if (!cleaned) return false;
  if (TITLE_BLOCK_PLACEHOLDER_RE.test(cleaned)) return false;
  if (TITLE_BLOCK_LABEL_WORDS_RE.test(cleaned)) return false;
  return true;
}

function isDateWeightOrScaleToken(token: string): boolean {
  const t = token.trim();
  if (/^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$/.test(t)) return true;
  if (/^\d+(?:\.\d+)?\s*(?:kg|g|lb|lbs|oz|mm|in)$/i.test(t)) return true;
  if (/^\d+:\d+$/.test(t)) return true;
  return false;
}

function detectTitleBlockPartNumber(tbText: string, fullText: string): boolean {
  const checkLines = (text: string): boolean => {
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const labelRe =
      /(?:part\s*(?:number|no\.?|#)|p\s*\/\s*n|dwg\.?\s*(?:number|no\.?|#)|drawing\s*(?:number|no\.?|#)|document\s*(?:number|no\.?|#)|enterprise\s+item\s+number)/i;
    const inlineRe =
      /(?:part\s*(?:number|no\.?|#)|p\s*\/\s*n|dwg\.?\s*(?:number|no\.?|#)|drawing\s*(?:number|no\.?|#)|document\s*(?:number|no\.?|#)|enterprise\s+item\s+number)\s*[:#=-]?\s*([A-Z0-9][A-Z0-9._/-]{2,})/i;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const inlineMatch = line.match(inlineRe);
      if (inlineMatch?.[1]) {
        const candidate = inlineMatch[1].trim();
        if (
          isMeaningfulFieldValue(candidate) &&
          /\d/.test(candidate) &&
          !isDateWeightOrScaleToken(candidate)
        ) {
          return true;
        }
      }

      if (labelRe.test(line)) {
        for (let offset = 1; offset <= 2 && i + offset < lines.length; offset += 1) {
          const nextLine = lines[i + offset];
          const tokens = nextLine.split(/\s+/);
          for (const token of tokens) {
            const cleaned = token.replace(/^[:=#(,]+|[,.)]+$/g, '');
            if (
              /^[A-Z0-9][A-Z0-9._/-]{2,}$/i.test(cleaned) &&
              /\d/.test(cleaned) &&
              isMeaningfulFieldValue(cleaned) &&
              !isDateWeightOrScaleToken(cleaned)
            ) {
              return true;
            }
          }
        }
      }
    }
    return false;
  };

  if (checkLines(tbText) || checkLines(fullText)) {
    return true;
  }

  // Handle CAD title blocks where pdf.js reorders cells vertically while keeping the label & ID inside the title block
  const hasPartLabelInTb =
    /\b(?:part\s*(?:number|no\.?|#)|p\s*\/\s*n|dwg\.?\s*(?:number|no\.?|#)|drawing\s*(?:number|no\.?|#))\b/i.test(
      tbText,
    );
  if (hasPartLabelInTb) {
    const codeTokens = tbText.match(/\b(?:drw-[A-Z0-9-]{4,}|[A-Z]{2,6}-\d{3,}[A-Z0-9-]*|\d{5,}[A-Z]?)\b/gi) ?? [];
    for (const token of codeTokens) {
      if (isMeaningfulFieldValue(token) && !isDateWeightOrScaleToken(token)) {
        return true;
      }
    }
  }

  return false;
}

function detectTitleBlockRevision(tbText: string, fullText: string): boolean {
  const isValidRevToken = (raw: string): boolean => {
    const cleaned = raw.trim().replace(/^[:=#(,]+|[,.)]+$/g, '');
    if (!isMeaningfulFieldValue(cleaned)) return false;
    if (/^(?:A0|A1|A2|A3|A4|A5|B1|B2|C1|D1)$/i.test(cleaned) && cleaned.length === 2 && /^A[0-5]$/i.test(cleaned)) {
      return false;
    }
    return /^(?:[A-Z]{1,2}(?:\.\d+)?|\d{1,2}(?:\.\d+)?|[A-Z]\d{1,2})$/i.test(cleaned);
  };

  const checkLines = (text: string): boolean => {
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const revLabelRe = /\b(?:major\s+revision|revision|rev\.?)\b/i;
    const inlineRevRe =
      /\b(?:major\s+revision|revision|rev\.?)\s*[:#=-]?\s*([A-Z0-9]{1,3}(?:\.\d+)?)\b/i;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      // Skip revision table header row ("Revision Date Description Responsible")
      if (/\brevision\b.*\bdate\b.*\bdescription\b/i.test(line)) {
        const nextRow = lines[i + 1] ?? '';
        const rowMatch = nextRow.match(/^([A-Z]{1,2}(?:\.\d+)?|\d{1,2}(?:\.\d+)?)\s+\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}/i);
        if (rowMatch?.[1] && isValidRevToken(rowMatch[1])) {
          return true;
        }
        continue;
      }

      const inlineMatch = line.match(inlineRevRe);
      if (inlineMatch?.[1] && isValidRevToken(inlineMatch[1])) {
        return true;
      }

      if (revLabelRe.test(line)) {
        for (let offset = 1; offset <= 2 && i + offset < lines.length; offset += 1) {
          const nextLine = lines[i + offset];
          if (/^\s*size\s*[:=-]/i.test(nextLine)) continue;
          const trimmedNext = nextLine.trim();
          if (isValidRevToken(trimmedNext)) {
            return true;
          }
        }
      }
    }
    return false;
  };

  return checkLines(tbText) || checkLines(fullText);
}

function detectDefaultTolerance(tbText: string, fullText: string): boolean {
  const combined = `${tbText}\n${fullText}`;

  // General tolerance standards (ISO 2768, ISO 22081, DIN 7168, GB/T 1804 / 14846)
  if (/\b(?:ISO\s*2768(?:-[fmcve]{1,2}[hkl]?)?|ISO\s*22081|DIN\s*7168|GB\/T\s*(?:1804|14846))\b/i.test(combined)) {
    return true;
  }

  // Explicit general/unspecified tolerance callouts or title-block tolerance headings
  if (
    /\b(?:unspecified|general|default)\s+(?:profile|surface|linear|angular|geometric|dimension(?:al)?)?\s*tolerances?\b/i.test(
      combined,
    ) ||
    /\ball\s+profile\s+tolerances?\s+to\s+be\b/i.test(combined) ||
    /\bdimension\s+tolerance\s+unless\s+otherwise\s+(?:specified|stated)\b/i.test(combined) ||
    /\btolerances?\s+unless\s+otherwise\s+(?:specified|stated)\b/i.test(combined)
  ) {
    return true;
  }

  // Decimal-place / angular tolerance tables (e.g., ".X +/- 0.5", "X.XX ± 0.05", "TOLERANCES: ... ± 0.1")
  if (
    /(?:\bX\.X{1,3}|\.X{1,3})\s*(?:±|\+\/-)\s*\d/i.test(combined) ||
    /\bunless\s+otherwise\s+(?:specified|stated)[\s\S]{0,220}(?:±|\+\/-)\s*\d/i.test(combined) ||
    /\btolerances?\s*[:=-][\s\S]{0,120}(?:±|\+\/-)\s*\d/i.test(combined)
  ) {
    return true;
  }

  return false;
}

interface NormalizedAuditFinding {
  id: string;
  priority: AuditPriority;
  pageNumber: number;
  location: string;
  description: string;
  impact: string;
  recommendedFix: string;
  asmeCitation?: string;
  unverifiedCitation?: boolean;
  costImpact: boolean;
  category: string;
  auditScope: AuditFindingScope;
  boundingBox?: AuditBoundingBox;
}

function appendMissingTitleBlockFindings(
  findings: NormalizedAuditFinding[],
  pageText: string,
  titleBlockText: string | undefined,
  sheetNumber: number | undefined,
  standard: AuditStandard,
): NormalizedAuditFinding[] {
  // Only run code-level title block checks on Sheet 1 when the PDF actually has a text layer
  if ((sheetNumber && sheetNumber > 1) || !pageText.trim()) {
    return findings;
  }

  const tbText = titleBlockText?.trim() || pageText;
  const hasPartNumber = detectTitleBlockPartNumber(tbText, pageText);
  const hasRevision = detectTitleBlockRevision(tbText, pageText);
  const hasDefaultTolerance = detectDefaultTolerance(tbText, pageText);

  const additions: NormalizedAuditFinding[] = [];
  const sheet1Findings = findings.filter((f) => f.pageNumber === 1);
  const missingWordRe = /\b(?:missing|omit|omitted|blank|empty|absent|no\s+|lack|lacks|lacking|unspecified|placeholder|not\s+(?:specified|defined|stated|present|filled|populated))\b/i;

  if (!hasPartNumber) {
    const alreadyFlagged = sheet1Findings.some((f) => {
      const text = `${f.location} ${f.description}`;
      return /\b(?:part\s*(?:number|no\.?)|dwg\.?\s*no\.?|drawing\s*(?:number|no\.?))\b/i.test(text) && missingWordRe.test(text);
    });
    if (!alreadyFlagged) {
      additions.push({
        id: 'finding-p1-tb-part-number',
        priority: 'P1',
        pageNumber: 1,
        location: 'Sheet 1, Title Block',
        description:
          'Title block is missing a valid Part Number (automated check of extracted PDF text layer found no non-placeholder part/drawing number).',
        impact:
          'Prevents unambiguous part identification across procurement, manufacturing routers, ERP/PLM release, and receiving inspection.',
        recommendedFix:
          'Populate a valid, controlled Part Number in the Sheet 1 title block before release.',
        costImpact: false,
        category: 'Clarity & Title Block',
        auditScope: 'gdt',
        boundingBox: { ymin: 820, xmin: 500, ymax: 985, xmax: 985 },
      });
    }
  }

  if (!hasRevision) {
    const alreadyFlagged = sheet1Findings.some((f) => {
      const text = `${f.location} ${f.description}`;
      return /\b(?:revision|rev\.?)\b/i.test(text) && missingWordRe.test(text);
    });
    if (!alreadyFlagged) {
      additions.push({
        id: 'finding-p1-tb-revision',
        priority: 'P1',
        pageNumber: 1,
        location: 'Sheet 1, Title Block',
        description:
          'Title block is missing a valid Revision level (automated check of extracted PDF text layer found no non-placeholder revision).',
        impact:
          'Creates configuration control risk because suppliers and quality teams cannot verify whether they are building to the latest released drawing.',
        recommendedFix:
          'Add an explicit Revision identifier (e.g., Rev A or Rev 1) in the Sheet 1 title block and revision block.',
        costImpact: false,
        category: 'Clarity & Title Block',
        auditScope: 'gdt',
        boundingBox: { ymin: 820, xmin: 500, ymax: 985, xmax: 985 },
      });
    }
  }

  if (!hasDefaultTolerance) {
    const alreadyFlagged = sheet1Findings.some((f) => {
      const text = `${f.location} ${f.description}`;
      return (
        /\b(?:default\s+tolerance|general\s+tolerance|unspecified\s+(?:profile\s+)?tolerance|tolerance\s+(?:block|table)|iso\s*2768)\b/i.test(
          text,
        ) && missingWordRe.test(text)
      );
    });
    if (!alreadyFlagged) {
      const defaultTolSuggestion =
        standard === 'ISO 1101:2017'
          ? 'an ISO 2768 / ISO 22081 general tolerance callout or general profile tolerance'
          : 'a title block tolerance table (e.g., .X / .XX / angular) or an unspecified general profile tolerance note';
      additions.push({
        id: 'finding-p1-tb-default-tolerance',
        priority: 'P1',
        pageNumber: 1,
        location: 'Sheet 1, Title Block / General Notes',
        description:
          'Title block and general notes do not specify a default/general tolerance (automated check of extracted PDF text layer found no tolerance table, general profile callout, or general tolerance standard).',
        impact:
          'Any untoleranced dimension or model-derived feature lacks legal acceptance limits, leading to manufacturing disputes and inconsistent inspection.',
        recommendedFix: `Define a default tolerance in the Sheet 1 title block or general notes using ${defaultTolSuggestion}.`,
        costImpact: false,
        category: 'Dimensions & Tolerances',
        auditScope: 'gdt',
        boundingBox: { ymin: 820, xmin: 500, ymax: 985, xmax: 985 },
      });
    }
  }

  if (additions.length === 0) {
    return findings;
  }

  return [...findings, ...additions].sort(
    (a, b) => PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority),
  );
}

function extractDefinedDatumsFromSheet1Summary(summaryText?: string): Set<string> {
  const result = new Set<string>();
  if (!summaryText || !summaryText.trim()) return result;

  const lineMatch = summaryText.match(/^Defined Datums:\s*(.+)$/im);
  const section = lineMatch?.[1]?.trim() ?? '';
  if (!section || /^none\b/i.test(section)) {
    return result;
  }

  // Match "Datum A", "Datums A, B, C", "Datums A, B, and C", and datum targets like "A1, A2, A3"
  const datumListMatches = section.matchAll(
    /\bdatums?\s+([A-Z]{1,2}(?:\d)?(?:\s*(?:,|and|&|-|–)\s*[A-Z]{1,2}(?:\d)?)*)/gi,
  );
  for (const match of datumListMatches) {
    const segment = match[1] ?? '';
    for (const token of segment.split(/(?:,|&|-|–|\band\b|\s)+/i)) {
      const cleaned = token.trim();
      if (!cleaned || /^(?:ON|IN|TO|AT|OF|BY|IS|AS|OR|NO|SHEET)$/i.test(cleaned)) continue;
      if (/^[A-Z]{1,2}\d?$/.test(cleaned)) {
        const label = normalizeDefinedDatumLabel(cleaned);
        if (label) result.add(label);
      }
    }
  }

  // Also capture explicit standalone target identifiers like "A1", "B2"
  for (const targetMatch of section.matchAll(/\b([A-Z]{1,2})\d\b/g)) {
    const label = targetMatch[1];
    if (label && !/^(?:A0|A1|A2|A3|A4|A5)$/.test(targetMatch[0])) {
      result.add(label);
    }
  }

  return result;
}

function formatCharacteristicLabel(characteristic: FcfCharacteristicType): string {
  switch (characteristic) {
    case 'position':
      return 'Position (⌖)';
    case 'profile_of_a_surface':
      return 'Profile of a Surface (⌓)';
    case 'profile_of_a_line':
      return 'Profile of a Line (⌒)';
    default:
      return characteristic.replace(/_/g, ' ');
  }
}

function resolveDatumEntryGeometry(
  datumRef: string,
  datumGeomMap: Map<string, DatumGeometryType>,
): DatumGeometryType {
  const letters = parseDatumLettersFromReference(datumRef);
  if (letters.length === 0) return 'unknown';
  if (letters.length > 1) {
    // Common datum (e.g., A-B): two coaxial cylinders form an axis; otherwise treat conservatively as higher-order constraint
    const types = letters.map((l) => datumGeomMap.get(l) ?? 'unknown');
    if (types.every((t) => t === 'cylinder_or_axis')) return 'cylinder_or_axis';
    if (types.every((t) => t === 'plane')) return 'plane';
    return 'unknown';
  }
  return datumGeomMap.get(letters[0]) ?? 'unknown';
}

function evaluatePositionProfileConstraint(
  fcf: FeatureControlFrameInfo,
  datumGeomMap: Map<string, DatumGeometryType>,
): { underConstrained: boolean; reason: string; zeroDatumPosition?: boolean; rotationalOnly?: boolean } {
  const isPosition = fcf.characteristic === 'position';
  const isProfile =
    fcf.characteristic === 'profile_of_a_surface' || fcf.characteristic === 'profile_of_a_line';
  if (!isPosition && !isProfile) {
    return { underConstrained: false, reason: '' };
  }

  // Respect standard exceptions: form-only profile, pattern-to-pattern self-relationship, lower composite segments
  if (
    fcf.intent === 'form_only' ||
    fcf.intent === 'pattern_self_relationship' ||
    fcf.intent === 'lower_composite_segment'
  ) {
    return { underConstrained: false, reason: '' };
  }

  const datumRefs = fcf.datums.filter((d) => parseDatumLettersFromReference(d).length > 0);
  const datumCount = datumRefs.length;

  if (fcf.intent === 'orientation_only') {
    if (datumCount === 0) {
      return {
        underConstrained: true,
        reason: 'an orientation-only control requires at least one datum reference to establish orientation',
      };
    }
    return { underConstrained: false, reason: '' };
  }

  const geomTypes = datumRefs.map((ref) => resolveDatumEntryGeometry(ref, datumGeomMap));
  const isPlanarLike = (g: DatumGeometryType) => g === 'plane' || g === 'width_or_center_plane';

  if (isPosition) {
    if (datumCount === 0) {
      return {
        underConstrained: true,
        zeroDatumPosition: true,
        reason:
          'it references no datums to establish a datum reference frame (a locating Position callout cannot constrain feature location without datum references)',
      };
    }

    if (datumCount === 1) {
      const primary = geomTypes[0];
      if (
        isPlanarLike(primary) &&
        (fcf.featureGeometry === 'single_hole_or_pin' ||
          fcf.featureGeometry === 'hole_or_feature_pattern' ||
          fcf.featureGeometry === 'cylindrical_surface' ||
          fcf.featureGeometry === 'contoured_or_3d_surface')
      ) {
        return {
          underConstrained: true,
          reason: `it references only a single planar/width datum (${datumRefs[0]}), which constrains 1 translation and 2 rotations (3 DOFs) and leaves in-plane X/Y translation and clocking rotation unconstrained`,
        };
      }
      if (
        (primary === 'sphere' || primary === 'point') &&
        (fcf.featureGeometry === 'hole_or_feature_pattern' ||
          fcf.featureGeometry === 'slot_or_width' ||
          fcf.featureGeometry === 'planar_surface')
      ) {
        return {
          underConstrained: true,
          rotationalOnly: true,
          reason: `it references only a point/sphere datum (${datumRefs[0]}), leaving all 3 rotational degrees of freedom unconstrained`,
        };
      }
    }

    if (datumCount === 2) {
      const [primary, secondary] = geomTypes;
      if (
        isPlanarLike(primary) &&
        isPlanarLike(secondary) &&
        (fcf.featureGeometry === 'single_hole_or_pin' ||
          fcf.featureGeometry === 'hole_or_feature_pattern')
      ) {
        return {
          underConstrained: true,
          reason: `it references only two planar/width datums (${datumRefs.join(' | ')}), which constrain 5 DOFs (2 translations, 3 rotations) and leave one linear translation unconstrained for locating the hole/pin feature`,
        };
      }
    }
  }

  if (isProfile) {
    if (datumCount === 0 && fcf.intent === 'location') {
      return {
        underConstrained: true,
        reason:
          'it is intended to locate the feature/surface but references no datums (a datumless profile controls form only, not location or orientation)',
      };
    }

    if (
      fcf.featureGeometry === 'all_over_or_general' ||
      fcf.featureGeometry === 'contoured_or_3d_surface'
    ) {
      if (datumCount === 1 && geomTypes[0] !== 'complex_surface' && geomTypes[0] !== 'unknown') {
        return {
          underConstrained: true,
          reason: `it references only one datum (${datumRefs[0]}), leaving translations and/or rotations unconstrained for a 3D contoured or all-over surface profile`,
        };
      }
      if (
        datumCount === 2 &&
        ((isPlanarLike(geomTypes[0]) && isPlanarLike(geomTypes[1])) ||
          (isPlanarLike(geomTypes[0]) && geomTypes[1] === 'cylinder_or_axis') ||
          (geomTypes[0] === 'cylinder_or_axis' && isPlanarLike(geomTypes[1])))
      ) {
        const missingAxisRot =
          geomTypes[0] === 'cylinder_or_axis' || geomTypes[1] === 'cylinder_or_axis';
        return {
          underConstrained: true,
          rotationalOnly: missingAxisRot,
          reason: missingAxisRot
            ? `it references only two datums (${datumRefs.join(' | ')}), leaving clocking rotation about the datum axis unconstrained for a 3D contoured or all-over surface profile`
            : `it references only two planar/width datums (${datumRefs.join(' | ')}), leaving one linear translation unconstrained for a 3D contoured or all-over surface profile`,
        };
      }
    }

    if (
      fcf.featureGeometry === 'single_hole_or_pin' ||
      fcf.featureGeometry === 'hole_or_feature_pattern' ||
      fcf.featureGeometry === 'cylindrical_surface'
    ) {
      if (datumCount === 1 && isPlanarLike(geomTypes[0])) {
        return {
          underConstrained: true,
          reason: `it references only a single planar/width datum (${datumRefs[0]}), leaving lateral X/Y translation and rotation unconstrained`,
        };
      }
      if (datumCount === 2 && isPlanarLike(geomTypes[0]) && isPlanarLike(geomTypes[1])) {
        return {
          underConstrained: true,
          reason: `it references only two planar/width datums (${datumRefs.join(' | ')}), leaving one in-plane linear translation unconstrained`,
        };
      }
    }
  }

  // Respect explicit vision-based under-constrained assessment (e.g., angled plane with 2 basic dims or clocked bolt circle missing tertiary datum)
  if (fcf.constraintStatus === 'under_constrained' && datumCount < 3) {
    const detail = fcf.missingConstraintDetail?.trim();
    const mentionsRotation = Boolean(detail && /\b(?:rotat|clock|angular)\b/i.test(detail));
    return {
      underConstrained: true,
      rotationalOnly: mentionsRotation,
      reason:
        detail ||
        `it references ${datumCount === 0 ? 'no datums' : `only ${datumRefs.join(' | ')}`}, leaving required degrees of freedom unconstrained for this feature`,
    };
  }

  return { underConstrained: false, reason: '' };
}

function appendDatumAndFcfConstraintFindings<
  T extends {
    id: string;
    priority: AuditPriority;
    pageNumber: number;
    location: string;
    description: string;
    impact: string;
    recommendedFix: string;
    asmeCitation?: string;
    unverifiedCitation?: boolean;
    costImpact: boolean;
    category: string;
    auditScope?: AuditFindingScope;
    boundingBox?: AuditBoundingBox;
  },
>(
  findings: T[],
  definedDatums: DefinedDatumInfo[],
  featureControlFrames: FeatureControlFrameInfo[],
  standard: AuditStandard,
  options: {
    checkUndefinedDatums: boolean;
    sheet1Summary?: string;
  },
): T[] {
  if (featureControlFrames.length === 0) {
    return findings;
  }

  const isIso = standard === 'ISO 1101:2017';
  const definedDatumSet = new Set<string>();
  const datumGeomMap = new Map<string, DatumGeometryType>();

  for (const d of definedDatums) {
    const label = normalizeDefinedDatumLabel(d.label);
    if (!label) continue;
    definedDatumSet.add(label);
    const existingGeom = datumGeomMap.get(label);
    if (!existingGeom || existingGeom === 'unknown') {
      datumGeomMap.set(label, d.geometryType);
    }
  }

  for (const sheet1Label of extractDefinedDatumsFromSheet1Summary(options.sheet1Summary)) {
    definedDatumSet.add(sheet1Label);
  }

  const additions: T[] = [];

  // 1. Check that every datum letter referenced in an FCF is defined on the drawing
  if (options.checkUndefinedDatums) {
    const flaggedUndefinedKeys = new Set<string>();

    for (const fcf of featureControlFrames) {
      const missingLetters: string[] = [];
      for (const datumRef of fcf.datums) {
        for (const letter of parseDatumLettersFromReference(datumRef)) {
          if (!definedDatumSet.has(letter) && !missingLetters.includes(letter)) {
            missingLetters.push(letter);
          }
        }
      }

      for (const missingLetter of missingLetters) {
        const dedupeKey = `${fcf.pageNumber}::${missingLetter}`;
        if (flaggedUndefinedKeys.has(dedupeKey)) continue;

        const datumMentionRe = new RegExp(`\\bdatum(?:s)?\\b[^.\\n]{0,30}\\b${missingLetter}\\b`, 'i');
        const undefinedWordRe =
          /\b(?:undefined|not\s+defined|missing|no\s+datum\s+(?:feature\s+)?symbol|does\s+not\s+exist|never\s+defined|absent|unidentified)\b/i;

        const alreadyFlagged = findings.some((f) => {
          if (f.pageNumber !== fcf.pageNumber) return false;
          const text = `${f.location} ${f.description}`;
          return datumMentionRe.test(text) && undefinedWordRe.test(text);
        });

        if (alreadyFlagged) {
          flaggedUndefinedKeys.add(dedupeKey);
          continue;
        }

        flaggedUndefinedKeys.add(dedupeKey);
        const charLabel = formatCharacteristicLabel(fcf.characteristic);
        const fcfDatumsText = fcf.datums.join(' | ');
        const citation = isIso ? 'ISO-1101-2017 8.2.3' : 'ASME-Y14.5-2018 7.10';

        additions.push({
          id: `finding-p${fcf.pageNumber}-p1-undef-datum-${missingLetter.toLowerCase()}`,
          priority: 'P1',
          pageNumber: fcf.pageNumber,
          location: fcf.location || `Sheet ${fcf.pageNumber}`,
          description: `${charLabel} feature control frame references Datum ${missingLetter} (|${fcfDatumsText}|), but Datum ${missingLetter} is not defined anywhere on the drawing by a Datum Feature Symbol or Datum Target.`,
          impact: `Inspection and fixture setup cannot establish Datum ${missingLetter}, making the tolerance callout ambiguous and unverifiable on the shop floor or CMM.`,
          recommendedFix: `Attach a Datum Feature Symbol (or Datum Target set) defining Datum ${missingLetter} on the intended datum feature, or update the feature control frame to reference only defined datums per ${standard}.`,
          asmeCitation: citation,
          costImpact: false,
          category: 'GD&T Compliance',
          auditScope: 'gdt',
          boundingBox: fcf.boundingBox,
        } as T);
      }
    }
  }

  // 2. Check that Position and Profile callouts reference enough datums to constrain the feature
  let constraintCheckIdx = 0;
  for (const fcf of featureControlFrames) {
    const check = evaluatePositionProfileConstraint(fcf, datumGeomMap);
    if (!check.underConstrained) continue;

    const isPosition = fcf.characteristic === 'position';
    const charRe = isPosition ? /\bposition(?:al)?\b|⌖/i : /\bprofile\b|⌓|⌒/i;
    const underConstrainedRe =
      /\b(?:under[- ]?constrain|insufficient\s+datum|not\s+enough\s+datum|missing\s+(?:secondary|tertiary|primary|clocking|datum|drf)|lack(?:s|ing)?\s+(?:a\s+)?(?:complete\s+)?(?:datum|drf|secondary|tertiary)|unconstrained|degrees?\s+of\s+freedom|dof|no\s+datum\s+reference|without\s+(?:a\s+)?datum|incomplete\s+(?:datum|drf)|float(?:s|ing)?)\b/i;

    const normalizedFcfLoc = fcf.location.toLowerCase().trim();
    const alreadyFlagged = findings.some((f) => {
      if (f.pageNumber !== fcf.pageNumber) return false;
      const text = `${f.location} ${f.description} ${f.impact}`;
      if (!charRe.test(text) || !underConstrainedRe.test(text)) return false;
      // Match same general location/view or datum list if present
      const fLoc = f.location.toLowerCase();
      if (normalizedFcfLoc && (fLoc.includes(normalizedFcfLoc) || normalizedFcfLoc.includes(fLoc))) {
        return true;
      }
      if (fcf.datums.length > 0 && fcf.datums.every((d) => text.includes(d))) {
        return true;
      }
      // If bounding boxes overlap significantly, treat as same FCF
      if (fcf.boundingBox && f.boundingBox) {
        const a = fcf.boundingBox;
        const b = f.boundingBox;
        const xOverlap = Math.max(0, Math.min(a.xmax, b.xmax) - Math.max(a.xmin, b.xmin));
        const yOverlap = Math.max(0, Math.min(a.ymax, b.ymax) - Math.max(a.ymin, b.ymin));
        if (xOverlap > 0 && yOverlap > 0) return true;
      }
      return false;
    });

    if (alreadyFlagged) continue;

    constraintCheckIdx += 1;
    const charLabel = formatCharacteristicLabel(fcf.characteristic);
    const drfDisplay = fcf.datums.length > 0 ? `|${fcf.datums.join('|')}|` : 'no datum references';
    const citation = isIso
      ? 'ISO-1101-2017 B.7'
      : check.zeroDatumPosition
        ? 'ASME-Y14.5-2018 10.2.1.3'
        : check.rotationalOnly
          ? 'ASME-Y14.5-2018 7.16'
          : 'ASME-Y14.5-2018 7.10';

    additions.push({
      id: `finding-p${fcf.pageNumber}-p1-drf-constraint-${constraintCheckIdx}`,
      priority: 'P1',
      pageNumber: fcf.pageNumber,
      location: fcf.location || `Sheet ${fcf.pageNumber}`,
      description: `${charLabel} callout (${drfDisplay}) does not reference enough datums to fully constrain the feature: ${check.reason}.`,
      impact:
        'Unconstrained translational or rotational degrees of freedom allow the tolerance zone to float during manufacturing and CMM inspection, risking assembly interference or inconsistent pass/fail acceptance.',
      recommendedFix: `Add the missing primary, secondary, and/or tertiary datum references to the ${charLabel} feature control frame so all functionally required degrees of freedom are locked per ${standard} (or explicitly specify a form-only/orientation-only refinement if partial constraint is intentional).`,
      asmeCitation: citation,
      costImpact: false,
      category: 'GD&T Compliance',
      auditScope: 'gdt',
      boundingBox: fcf.boundingBox,
    } as T);
  }

  if (additions.length === 0) {
    return findings;
  }

  return [...findings, ...additions].sort((a, b) => {
    const priorityDelta = PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority);
    if (priorityDelta !== 0) return priorityDelta;
    return a.pageNumber - b.pageNumber;
  });
}

interface SavedReplayReportEntry {
  normalizedStem: string;
  partNumber: string | null;
  filePath: string;
}

let cachedReplayIndex: SavedReplayReportEntry[] | null = null;

function isDevMockReplayEnabled(flag?: boolean): boolean {
  if (process.env.NODE_ENV === 'production') {
    return false;
  }
  return Boolean(flag) || process.env.DEV_MOCK_REPLAY === 'true';
}

function normalizeReplayKey(name: string): string {
  return name
    .replace(/\.pdf$/i, '')
    .replace(/\.json$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function extractLeadingPartNumber(name: string): string | null {
  const match = name.trim().match(/^(\d{6,})/);
  return match ? match[1] : null;
}

function getSavedReplayIndex(): SavedReplayReportEntry[] {
  if (cachedReplayIndex) {
    return cachedReplayIndex;
  }
  const entries: SavedReplayReportEntry[] = [];
  const reportsRoot = path.resolve(process.cwd(), 'audit-reports');
  try {
    if (fs.existsSync(reportsRoot)) {
      for (const batchDir of fs.readdirSync(reportsRoot)) {
        const jsonDir = path.join(reportsRoot, batchDir, 'json');
        if (!fs.existsSync(jsonDir) || !fs.statSync(jsonDir).isDirectory()) continue;
        for (const file of fs.readdirSync(jsonDir)) {
          if (!file.toLowerCase().endsWith('.json')) continue;
          entries.push({
            normalizedStem: normalizeReplayKey(file),
            partNumber: extractLeadingPartNumber(file),
            filePath: path.join(jsonDir, file),
          });
        }
      }
    }
  } catch {
    // Ignore filesystem errors during dev replay discovery
  }
  cachedReplayIndex = entries;
  return entries;
}

function findSavedReplayReport(fileName: string): {
  drawingName?: string;
  executive_summary?: string;
  findings?: Array<
    AuditFindingPayload & {
      id?: string;
      boundingBox?: AuditBoundingBox;
    }
  >;
} | null {
  const index = getSavedReplayIndex();
  if (index.length === 0) return null;

  const targetStem = normalizeReplayKey(fileName);
  const targetPart = extractLeadingPartNumber(fileName);

  const match =
    index.find((e) => e.normalizedStem === targetStem) ||
    (targetPart ? index.find((e) => e.partNumber === targetPart) : undefined) ||
    index.find(
      (e) =>
        targetStem.length >= 8 &&
        (e.normalizedStem.includes(targetStem) || targetStem.includes(e.normalizedStem)),
    );

  if (!match) return null;
  try {
    return JSON.parse(fs.readFileSync(match.filePath, 'utf-8')) as {
      drawingName?: string;
      executive_summary?: string;
      findings?: Array<
        AuditFindingPayload & {
          id?: string;
          boundingBox?: AuditBoundingBox;
        }
      >;
    };
  } catch {
    return null;
  }
}

function buildDevMockFixtureFindings(
  sheetNum: number,
  activeRulebook: RulebookDigest,
  activeWelding: WeldingRulebookDigest | null,
  isAssembly: boolean,
): Array<AuditFindingPayload & { boundingBox?: AuditBoundingBox }> {
  const isIso = activeRulebook.standard === 'ISO 1101:2017';
  const validGdtCitation = isIso ? 'ISO-1101-2017 8.2.2.1.3' : 'ASME-Y14.5-2018 6.3.2';
  const validDatumCitation = isIso ? 'ISO-1101-2017 8.2.1' : 'ASME-Y14.5-2018 7.10';
  const unverifiedSample = isIso ? 'ISO-1101-2017 99.9.9' : 'ASME-Y14.5-2018 99.9.9';

  const fixtures: Array<AuditFindingPayload & { boundingBox?: AuditBoundingBox }> = [
    {
      priority: 'P1',
      pageNumber: sheetNum,
      location: `Sheet ${sheetNum}, Front View, Zone B3`,
      description:
        '[Dev Mock] Feature control frame lacks a complete datum reference frame for the primary mounting pattern.',
      impact:
        'Leaves rotational degrees of freedom unconstrained during inspection and fixture setup.',
      recommendedFix: `Complete the datum reference frame and verify callout syntax per ${activeRulebook.standard}.`,
      asmeCitation: validGdtCitation,
      costImpact: false,
      category: 'GD&T Compliance',
      auditScope: 'gdt',
      boundingBox: { ymin: 220, xmin: 180, ymax: 310, xmax: 340 },
    },
    {
      priority: 'P2',
      pageNumber: sheetNum,
      location: `Sheet ${sheetNum}, General Notes, Zone F8`,
      description:
        '[Dev Mock] Unspecified profile note does not clarify whether datum surfaces are excluded from general profile control.',
      impact:
        'Ambiguity during CMM evaluation can cause conflicting pass/fail results between supplier and receiving inspection.',
      recommendedFix:
        'Clarify that general profile applies to all surfaces except explicitly toleranced datum features.',
      asmeCitation: unverifiedSample,
      costImpact: false,
      category: 'Dimensions & Tolerances',
      auditScope: 'gdt',
      boundingBox: { ymin: 620, xmin: 640, ymax: 710, xmax: 910 },
    },
  ];

  if (sheetNum === 1) {
    fixtures.push({
      priority: 'P3',
      pageNumber: 1,
      location: 'Sheet 1, Detail View A, Zone D5',
      description:
        '[Dev Mock] Tight ±0.05 mm tolerance on non-mating clearance edge increases machining setup and inspection cost.',
      impact: 'Drives unnecessary secondary finishing operations and higher unit part cost.',
      recommendedFix: 'Relax non-functional clearance tolerance to ±0.25 mm unless stack-up requires tighter control.',
      asmeCitation: validDatumCitation,
      costImpact: true,
      category: 'Manufacturability & Cost',
      auditScope: 'gdt',
      boundingBox: { ymin: 410, xmin: 420, ymax: 500, xmax: 560 },
    });
  }

  if (isAssembly && sheetNum === 1) {
    fixtures.push({
      priority: 'P1',
      pageNumber: 1,
      location: 'Sheet 1, BOM / Parts List, Zone G10',
      description:
        '[Dev Mock] BOM item quantity check: verify ballooned fastener callouts match total Parts List quantity.',
      impact: 'Quantity mismatch between BOM and views can result in short-shipped hardware kits.',
      recommendedFix: 'Reconcile balloon multipliers on assembly views against Parts List quantities.',
      asmeCitation: '',
      costImpact: false,
      category: 'BOM & Assembly',
      auditScope: 'gdt',
      boundingBox: { ymin: 720, xmin: 680, ymax: 840, xmax: 950 },
    });
  }

  if (activeWelding && sheetNum === 1) {
    const validWeldCitation =
      activeWelding.standard === 'ISO 2553:2019' ? 'ISO-2553-2019 5.5.1' : 'AWS-A2.4-2007 5.3';
    fixtures.push({
      priority: 'P1',
      pageNumber: 1,
      location: 'Sheet 1, Weld Joint Detail, Zone C4',
      description:
        '[Dev Mock] Fillet weld symbol specifies size without clarifying length/pitch or continuous all-around intent.',
      impact: 'Fabricator may under-weld or over-weld joint, affecting structural strength and distortion.',
      recommendedFix: `Specify weld length/pitch or continuous requirement per ${activeWelding.standard}.`,
      asmeCitation: validWeldCitation,
      costImpact: false,
      category: 'Welding Compliance',
      auditScope: 'welding',
      boundingBox: { ymin: 320, xmin: 340, ymax: 400, xmax: 470 },
    });
  }

  return fixtures;
}

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;
  const trustProxySetting = parseTrustProxyEnv(process.env.TRUST_PROXY) ?? false;
  let activeAuditCount = 0;

  app.disable('x-powered-by');
  if (trustProxySetting !== false) {
    app.set('trust proxy', trustProxySetting);
  }

  // Baseline security headers (omit X-Frame-Options so iframe embeds continue working)
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  // Optional strict CORS allowlist for self-hosted deployments
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (ALLOWED_ORIGINS.size > 0 && typeof origin === 'string') {
      if (ALLOWED_ORIGINS.has(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, X-Access-Key, X-Audit-Session',
        );
      } else {
        res.status(403).json({ error: 'Origin not allowed by server configuration.' });
        return;
      }
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Enforce a 1 MB JSON body cap on /api/benchmarks before the 45 MB audit JSON parser
  app.use('/api/benchmarks', express.json({ limit: '1mb' }));
  app.use(express.json({ limit: '45mb' }));
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    const bodyErr = err as { type?: string; status?: number };
    if (bodyErr && (bodyErr.type === 'entity.too.large' || bodyErr.status === 413)) {
      res.status(413).json({ error: 'Request payload exceeds the allowed size limit.' });
      return;
    }
    next(err);
  });

  const optionalAccessKeyMiddleware = (req: Request, res: Response, next: NextFunction) => {
    if (!requireOptionalAccessKey(req, res)) {
      return;
    }
    next();
  };
  app.use('/api/audit', optionalAccessKeyMiddleware);
  app.use('/api/benchmarks', optionalAccessKeyMiddleware);

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      accessKeyRequired: isAccessKeyRequired(),
      rateLimit: {
        maxRequests: AUDIT_RATE_LIMIT_MAX,
        windowMs: AUDIT_RATE_LIMIT_WINDOW_MS,
        maxConcurrentAudits: MAX_CONCURRENT_AUDITS,
      },
      rulebooks: {
        'ASME Y14.5-2018': {
          file: RULEBOOKS['ASME Y14.5-2018'].rulebookFile,
          rules: RULEBOOKS['ASME Y14.5-2018'].ruleCount,
        },
        'ISO 1101:2017': {
          file: RULEBOOKS['ISO 1101:2017'].rulebookFile,
          rules: RULEBOOKS['ISO 1101:2017'].ruleCount,
        },
      },
      weldingRulebooks: {
        'AWS A2.4:2007': {
          file: WELDING_RULEBOOKS['AWS A2.4:2007'].rulebookFile,
          rules: WELDING_RULEBOOKS['AWS A2.4:2007'].ruleCount,
        },
        'ISO 2553:2019': {
          file: WELDING_RULEBOOKS['ISO 2553:2019'].rulebookFile,
          rules: WELDING_RULEBOOKS['ISO 2553:2019'].ruleCount,
        },
      },
      model: MODEL_NAME,
    });
  });

  app.post('/api/audit/session', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      fileName?: string;
      totalPages?: number;
      mockReplay?: boolean;
    };
    if (isDevMockReplayEnabled(body.mockReplay)) {
      res.json({ auditSessionToken: undefined });
      return;
    }

    const userKey = getClientIp(req);
    const rate = auditRateLimiter.check(userKey);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: buildAuditRateLimitError(rate.retryAfterSec),
      });
      return;
    }

    const totalPages =
      typeof body.totalPages === 'number' && Number.isFinite(body.totalPages) && body.totalPages >= 1
        ? Math.floor(body.totalPages)
        : 1;
    const auditSessionToken = createAuditSessionToken(userKey, totalPages);
    res.json({ auditSessionToken });
  });

  app.post('/api/audit', async (req: Request, res: Response) => {
    if (MAX_CONCURRENT_AUDITS > 0 && activeAuditCount >= MAX_CONCURRENT_AUDITS) {
      res.setHeader('Retry-After', '10');
      res.status(503).json({
        error: 'The audit server is currently at capacity. Please retry in a few seconds.',
      });
      return;
    }

    const bodyForQuota = (req.body ?? {}) as AuditRequestBody;
    const isDevReplayReq = isDevMockReplayEnabled(bodyForQuota.mockReplay);
    const hasDrawingPayload =
      (typeof bodyForQuota.pdfBase64 === 'string' && bodyForQuota.pdfBase64.trim().length > 0) ||
      (Array.isArray(bodyForQuota.pageImages) && bodyForQuota.pageImages.length > 0);
    let quotaUserKey: string | null = null;
    let activeSession: AuditSessionRecord | null = null;
    let gotGeminiResponse = false;

    if (!isDevReplayReq && hasDrawingPayload) {
      const userKey = getClientIp(req);
      const requestedSheetNum =
        typeof bodyForQuota.sheetNumber === 'number' &&
        Number.isFinite(bodyForQuota.sheetNumber) &&
        bodyForQuota.sheetNumber >= 1
          ? Math.floor(bodyForQuota.sheetNumber)
          : !bodyForQuota.sheetNumber && (bodyForQuota.pageCount ?? 1) <= 1
            ? 1
            : undefined;
      const matchedSession = consumeAuditSessionSheet(
        extractAuditSessionToken(req),
        userKey,
        requestedSheetNum,
      );
      if (matchedSession) {
        activeSession = matchedSession;
        quotaUserKey = userKey;
      } else {
        const rate = auditRateLimiter.check(userKey);
        if (!rate.allowed) {
          res.setHeader('Retry-After', String(rate.retryAfterSec));
          res.status(429).json({
            error: buildAuditRateLimitError(rate.retryAfterSec),
          });
          return;
        }
        quotaUserKey = userKey;
      }
    }

    activeAuditCount += 1;
    try {
      const body = (req.body ?? {}) as AuditRequestBody;
      const selectedStandard = resolveAuditStandard(body.standard);
      const isAssembly = Boolean(body.isAssembly);
      const isWelded = isAssembly && Boolean(body.isWelded);
      const requestedWeldingStandard = isWelded
        ? resolveWeldingStandard(body.weldingStandard)
        : null;
      const activeRulebook = RULEBOOKS[selectedStandard];
      const activeWelding = requestedWeldingStandard
        ? WELDING_RULEBOOKS[requestedWeldingStandard]
        : null;

      // Dynamic Rulebook Routing Engine
      let effectiveSystemInstruction = activeRulebook.systemInstruction;
      let effectiveRulebookVersion: string = activeRulebook.standard;
      let effectiveRuleCount = activeRulebook.ruleCount;

      if (isAssembly && activeWelding) {
        effectiveSystemInstruction = buildWeldedAssemblySystemInstruction(
          activeRulebook,
          activeWelding,
        );
        effectiveRulebookVersion = `${activeRulebook.standard} + ${activeWelding.standard}`;
        effectiveRuleCount = activeRulebook.ruleCount + activeWelding.ruleCount;
      } else if (isAssembly) {
        effectiveSystemInstruction = buildNonWeldedAssemblySystemInstruction(activeRulebook);
        effectiveRulebookVersion = `${activeRulebook.standard} (Assembly)`;
      }
      const fileName =
        typeof body.fileName === 'string' && body.fileName.trim()
          ? body.fileName.trim()
          : 'Uploaded_Drawing.pdf';
      const pageCount =
        typeof body.pageCount === 'number' && Number.isFinite(body.pageCount) && body.pageCount > 0
          ? Math.floor(body.pageCount)
          : 1;
      const sheetNumber =
        typeof body.sheetNumber === 'number' &&
        Number.isFinite(body.sheetNumber) &&
        body.sheetNumber >= 1
          ? Math.floor(body.sheetNumber)
          : undefined;
      const totalPages = Math.max(
        pageCount,
        sheetNumber ?? 1,
        typeof body.totalPages === 'number' && Number.isFinite(body.totalPages) && body.totalPages > 0
          ? Math.floor(body.totalPages)
          : 1,
      );

      const parts: Part[] = [];
      const hasPdf = typeof body.pdfBase64 === 'string' && body.pdfBase64.trim().length > 0;
      let tileCount = 0;
      let overviewImageCount = 0;

      if (hasPdf) {
        parts.push({
          inlineData: {
            mimeType: 'application/pdf',
            data: body.pdfBase64!.trim(),
          },
        });
      }

      if (Array.isArray(body.pageImages) && body.pageImages.length > 0) {
        for (const pageImg of body.pageImages.slice(0, 12)) {
          if (
            pageImg &&
            typeof pageImg.data === 'string' &&
            pageImg.data.trim().length > 0 &&
            typeof pageImg.mimeType === 'string'
          ) {
            const bounds = pageImg.tileBounds;
            const isTile =
              bounds !== undefined &&
              bounds !== null &&
              typeof bounds === 'object' &&
              typeof bounds.xMin === 'number' &&
              Number.isFinite(bounds.xMin) &&
              typeof bounds.yMin === 'number' &&
              Number.isFinite(bounds.yMin) &&
              typeof bounds.xMax === 'number' &&
              Number.isFinite(bounds.xMax) &&
              typeof bounds.yMax === 'number' &&
              Number.isFinite(bounds.yMax);
            if (isTile) {
              tileCount += 1;
              parts.push({
                inlineData: {
                  mimeType: pageImg.mimeType,
                  data: pageImg.data.trim(),
                },
                mediaResolution: {
                  level: PartMediaResolutionLevel.MEDIA_RESOLUTION_HIGH,
                },
              });
            } else {
              overviewImageCount += 1;
              parts.push({
                inlineData: {
                  mimeType: pageImg.mimeType,
                  data: pageImg.data.trim(),
                },
              });
            }
          }
        }
      }

      if (parts.length === 0) {
        res.status(400).json({
          error: 'No drawing PDF or rendered page images were provided for inspection.',
        });
        return;
      }

      const { facts: sheetFacts, allFacts: allSheetFacts } = resolveRequestSheetFacts(
        body,
        sheetNumber,
        totalPages,
      );
      const citationIndex = new CitationIndex([
        ...activeRulebook.citationIds,
        ...(activeWelding?.citationIds ?? []),
      ]);

      if (isDevMockReplayEnabled(body.mockReplay)) {
        const targetSheet = sheetNumber ?? 1;
        const saved = findSavedReplayReport(fileName);
        const drawingName =
          saved?.drawingName?.trim() || `${fileName.replace(/\.pdf$/i, '')} [Dev Replay]`;

        const savedFindingsForRequest = Array.isArray(saved?.findings)
          ? sheetNumber
            ? saved.findings.filter((f) => (f.pageNumber ?? 1) === targetSheet)
            : saved.findings
          : [];

        const rawSourceFindings =
          savedFindingsForRequest.length > 0
            ? savedFindingsForRequest
            : buildDevMockFixtureFindings(targetSheet, activeRulebook, activeWelding, isAssembly);

        const normalizedReplayFindings = normalizeModelFindings(rawSourceFindings, {
          totalPages,
          sheetNumber,
          baseStandard: activeRulebook.standard,
          baseValidRuleIds: activeRulebook.validRuleIds,
          weldingStandard: activeWelding?.standard ?? null,
          weldingValidRuleIds: activeWelding?.validRuleIds ?? null,
        });

        const extractedPageText = sanitizeExtractedPageText(body.pageText);
        const extractedTitleBlockText = sanitizeExtractedPageText(body.titleBlockText);
        const tbReplayFindings = appendMissingTitleBlockFindings(
          normalizedReplayFindings,
          extractedPageText,
          extractedTitleBlockText || undefined,
          sheetNumber,
          activeRulebook.standard,
        );
        const replayPolicyResult = applyFindingPolicy(tbReplayFindings, sheetFacts, citationIndex);
        const replayTextFindings = sheetFacts
          ? textLayerFindings({
              facts: sheetFacts,
              totalPagesInFile: totalPages,
              includeDocumentLevel: !sheetNumber || sheetNumber === 1,
            })
          : [];
        const finalReplayFindings = [...replayPolicyResult.findings, ...replayTextFindings].sort(
          (a, b) => {
            const priorityDelta =
              PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority);
            if (priorityDelta !== 0) return priorityDelta;
            return a.pageNumber - b.pageNumber;
          },
        );

        const replayModeTag = saved && savedFindingsForRequest.length > 0 ? 'dev-replay' : 'dev-mock';
        const baseReplaySummary =
          saved && savedFindingsForRequest.length > 0 && saved.executive_summary?.trim()
            ? normalizeSingleParagraph(saved.executive_summary)
            : `Dev mock/replay review of ${drawingName} (${effectiveRulebookVersion}) generated ${finalReplayFindings.length} local findings without using Gemini API credits.`;
        const executiveSummary = appendTextPolicySummaryNote(
          baseReplaySummary,
          tbReplayFindings,
          replayPolicyResult.findings,
          replayPolicyResult.suppressed.length,
          replayTextFindings.length,
          finalReplayFindings,
        );

        const markdown = formatMarkdownReport(
          drawingName,
          executiveSummary,
          finalReplayFindings,
          activeWelding?.standard ?? null,
        );

        res.json({
          drawingName,
          executive_summary: executiveSummary,
          generalAssessment: executiveSummary,
          findings: finalReplayFindings,
          ...(allSheetFacts ? { sheetFacts: allSheetFacts } : {}),
          suppressedFindings: replayPolicyResult.suppressed,
          markdown,
          analyzedAt: new Date().toISOString(),
          rulebookVersion: effectiveRulebookVersion,
          ruleCount: effectiveRuleCount,
          pageCount: totalPages,
          modelUsed: replayModeTag,
          isAssembly,
          isWelded: Boolean(activeWelding),
          weldingStandard: activeWelding?.standard ?? null,
          reasoningDepth: body.reasoningDepth === 'deep' ? 'deep' : 'standard',
          usage: createEmptyAuditUsage(),
        });
        return;
      }

      const extractedPageText = sanitizeExtractedPageText(body.pageText);
      const extractedTitleBlockText = sanitizeExtractedPageText(body.titleBlockText);

      const documentScopePrompt = sheetNumber
        ? `Conduct a formal Senior Mechanical Engineer manufacturing design review of Sheet ${sheetNumber} of ${totalPages} from the engineering drawing file "${fileName}". Set pageNumber to ${sheetNumber} for every finding on this sheet.`
        : `Conduct a formal Senior Mechanical Engineer manufacturing design review of the attached engineering drawing file "${fileName}" (${totalPages} ${totalPages === 1 ? 'sheet/page' : 'sheets/pages'}).`;

      const assemblyScopeLine = activeWelding
        ? `This drawing represents a WELDED ASSEMBLY. In addition to ${activeRulebook.standard}, verify that the BOM / Parts List quantities and item numbers match every balloon on the views, and audit all visible welding/brazing/NDE callouts against ${activeWelding.standard}. Tag every welding/brazing/NDE finding with auditScope="welding" and exact ${activeWelding.standard} citation_id, and tag all GD&T/BOM/general findings with auditScope="gdt".`
        : isAssembly
          ? `This drawing represents a NON-WELDED ASSEMBLY. Proceed with the ${activeRulebook.standard} audit and explicitly verify that the BOM / Parts List item numbers and quantities match the balloons shown on the drawing views (flag any quantity or missing-balloon discrepancy under category "BOM & Assembly"). Set auditScope="gdt" for all findings.`
          : 'Set auditScope="gdt" for all findings.';

      const sheet1ContextText =
        sheetNumber &&
        sheetNumber > 1 &&
        typeof body.sheet1Summary === 'string' &&
        body.sheet1Summary.trim().length > 0
          ? `\n\n=== SHEET 1 DRAWING CONTEXT (ALREADY DEFINED ON SHEET 1) ===\n${body.sheet1Summary.trim()}\n=== END SHEET 1 CONTEXT ===\nIMPORTANT FOR SHEET ${sheetNumber} OF ${totalPages}: The title block, defined datums, general notes, and default tolerances listed above are already defined on Sheet 1 and govern the full drawing set. Do NOT flag those items as missing on Sheet ${sheetNumber} just because they are not repeated on this sheet. Only flag an issue if Sheet ${sheetNumber} contradicts Sheet 1, omits something required specifically on Sheet ${sheetNumber}, or references a datum, note, or tolerance not defined on Sheet 1 or Sheet ${sheetNumber}.`
          : '';

      const extractedTextBlock = extractedPageText
        ? `\n\n=== EXTRACTED PDF TEXT LAYER (SHEET ${sheetNumber ?? 1}) ===\nThe text below was extracted directly from the PDF text layer via pdf.js. Trust this extracted text for exact numbers, dimensions, tolerances, part numbers, revisions, and notes whenever present; use the drawing image/PDF for geometry, views, symbols, leader attachments, and spatial layout.\n${extractedPageText}\n=== END EXTRACTED PDF TEXT LAYER ===`
        : '';

      const sheetFactsBlock = sheetFacts
        ? `\n\n${formatSheetFactsForPrompt(sheetFacts, totalPages)}`
        : '';

      const tileInstructionsBlock =
        tileCount > 0
          ? hasPdf
            ? '\n\nThe PDF is the whole sheet. The images are zoomed tiles of it, left to right, top to bottom, with overlap. Read small text, basic dimensions, datum symbols and hole counts from the tiles. Report each issue once. box_2d is always relative to the whole sheet.'
            : overviewImageCount > 0
              ? '\n\nThe first image is the overview of the whole sheet. The remaining images are zoomed tiles of it, left to right, top to bottom, with overlap. Read small text, basic dimensions, datum symbols and hole counts from the tiles. Report each issue once. box_2d is always relative to the whole sheet.'
              : '\n\nThe images are zoomed tiles of the sheet, left to right, top to bottom, with overlap. Read small text, basic dimensions, datum symbols and hole counts from the tiles. Report each issue once. box_2d is always relative to the whole sheet.'
          : '';

      parts.push({
        text: `${documentScopePrompt}${tileInstructionsBlock}${sheet1ContextText}${extractedTextBlock}${sheetFactsBlock}

Evaluate all visible views, sections, dimensions, tolerance indicators / feature control frames, datum references, general notes, tolerances, material/finish callouts, and title block information against the ${effectiveRulebookVersion} rulebook and practical manufacturing / cost-driver best practices. Explicitly verify that every datum referenced in any feature control frame is defined on the drawing (or Sheet 1 Context) and that every Position and Profile callout references enough datums to constrain the feature.
${assemblyScopeLine}

Return structured JSON in exact schema order: first drawingName, then definedDatums (every datum symbol/target defined on this sheet), then featureControlFrames (every FCF on this sheet), then exhaustive prioritized actionable findings (P0, P1, P2, P3) with tight normalized [ymin, xmin, ymax, xmax] (0-1000) box_2d coordinates for every localized finding, and finally executive_summary (a single clean prose paragraph with no bullet points summarizing the exact findings you just detected so the count and details match).`,
      });

      const ai = getGeminiClient();
      const resolvedReasoningDepth = body.reasoningDepth === 'deep' ? 'deep' : 'standard';
      const thinkingLevel =
        resolvedReasoningDepth === 'deep' ? ThinkingLevel.HIGH : ThinkingLevel.MEDIUM;

      const callStartedAt = Date.now();
      const response = await generateAuditWithRetry(
        ai,
        parts,
        thinkingLevel,
        effectiveSystemInstruction,
      );
      const usage = extractAndLogUsageMetadata(response, {
        route: '/api/audit',
        fileName,
        sheet: sheetNumber ?? 1,
        durationMs: Date.now() - callStartedAt,
      });
      gotGeminiResponse = true;
      if (activeSession) {
        activeSession.hasGeminiResponse = true;
      }
      const rawText = (response.text ?? '').trim();

      if (!rawText) {
        res.status(502).json({
          error: 'The model returned an empty audit response. Please retry the drawing analysis.',
        });
        return;
      }

      const parsed = parseModelJsonResponse<{
        drawingName?: string;
        definedDatums?: DefinedDatumInfo[];
        featureControlFrames?: FeatureControlFramePayload[];
        findings?: AuditFindingPayload[];
        executive_summary?: string;
        generalAssessment?: string;
      }>(rawText);

      const drawingName =
        typeof parsed.drawingName === 'string' && parsed.drawingName.trim()
          ? parsed.drawingName.trim()
          : fileName;
      const rawSummary =
        typeof parsed.executive_summary === 'string' && parsed.executive_summary.trim()
          ? parsed.executive_summary
          : typeof parsed.generalAssessment === 'string' && parsed.generalAssessment.trim()
            ? parsed.generalAssessment
            : '';
      const executiveSummary =
        normalizeSingleParagraph(rawSummary) ||
        `Engineering design review completed against ${activeRulebook.standard} and manufacturing readiness criteria.`;

      const normalizedFindings = normalizeModelFindings(parsed.findings, {
        totalPages,
        sheetNumber,
        baseStandard: activeRulebook.standard,
        baseValidRuleIds: activeRulebook.validRuleIds,
        weldingStandard: activeWelding?.standard ?? null,
        weldingValidRuleIds: activeWelding?.validRuleIds ?? null,
      });

      const normalizedDefinedDatums = normalizeDefinedDatums(
        parsed.definedDatums,
        sheetNumber ?? 1,
        totalPages,
      );
      const normalizedFeatureControlFrames = normalizeFeatureControlFrames(
        parsed.featureControlFrames,
        sheetNumber ?? 1,
        totalPages,
      );

      const titleBlockCheckedFindings = appendMissingTitleBlockFindings(
        normalizedFindings,
        extractedPageText,
        extractedTitleBlockText || undefined,
        sheetNumber,
        activeRulebook.standard,
      );

      // For single-page drawings, run deterministic datum-definition and Position/Profile constraint checks immediately.
      // For multi-page drawings, cross-sheet datum & constraint checks run in /api/audit/reconcile once all sheets' defined datums are collected.
      const checkedFindings =
        totalPages === 1
          ? appendDatumAndFcfConstraintFindings(
              titleBlockCheckedFindings,
              normalizedDefinedDatums,
              normalizedFeatureControlFrames,
              activeRulebook.standard,
              {
                checkUndefinedDatums: true,
                sheet1Summary: body.sheet1Summary,
              },
            )
          : titleBlockCheckedFindings;

      const policyResult = applyFindingPolicy(checkedFindings, sheetFacts, citationIndex);
      const deterministicTextFindings = sheetFacts
        ? textLayerFindings({
            facts: sheetFacts,
            totalPagesInFile: totalPages,
            includeDocumentLevel: !sheetNumber || sheetNumber === 1,
          })
        : [];
      const finalFindings = [...policyResult.findings, ...deterministicTextFindings].sort((a, b) => {
        const priorityDelta =
          PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority);
        if (priorityDelta !== 0) return priorityDelta;
        return a.pageNumber - b.pageNumber;
      });

      const finalExecutiveSummary = appendTextPolicySummaryNote(
        executiveSummary,
        checkedFindings,
        policyResult.findings,
        policyResult.suppressed.length,
        deterministicTextFindings.length,
        finalFindings,
      );

      const markdown = formatMarkdownReport(
        drawingName,
        finalExecutiveSummary,
        finalFindings,
        activeWelding?.standard ?? null,
      );

      res.json({
        drawingName,
        executive_summary: finalExecutiveSummary,
        generalAssessment: finalExecutiveSummary,
        findings: finalFindings,
        ...(allSheetFacts ? { sheetFacts: allSheetFacts } : {}),
        suppressedFindings: policyResult.suppressed,
        definedDatums: normalizedDefinedDatums,
        featureControlFrames: normalizedFeatureControlFrames,
        markdown,
        analyzedAt: new Date().toISOString(),
        rulebookVersion: effectiveRulebookVersion,
        ruleCount: effectiveRuleCount,
        pageCount: totalPages,
        modelUsed: MODEL_NAME,
        isAssembly,
        isWelded: Boolean(activeWelding),
        weldingStandard: activeWelding?.standard ?? null,
        reasoningDepth: resolvedReasoningDepth,
        usage,
      });
    } catch (err) {
      if (!gotGeminiResponse) {
        if (activeSession) {
          releaseSessionSlotIfUnused(activeSession);
        } else if (quotaUserKey) {
          auditRateLimiter.release(quotaUserKey);
        }
      }
      console.error('[Drawing Audit API] /api/audit failed:', err);
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    } finally {
      activeAuditCount = Math.max(0, activeAuditCount - 1);
    }
  });

  app.post('/api/audit/sheet1-summary', async (req: Request, res: Response) => {
    if (MAX_CONCURRENT_AUDITS > 0 && activeAuditCount >= MAX_CONCURRENT_AUDITS) {
      res.setHeader('Retry-After', '10');
      res.status(503).json({
        error: 'The audit server is currently at capacity. Please retry in a few seconds.',
      });
      return;
    }

    let sheet1Session: AuditSessionRecord | null = null;
    let sheet1GotGeminiResponse = false;

    activeAuditCount += 1;
    try {
      const body = (req.body ?? {}) as Sheet1SummaryRequestBody;
      const fileName =
        typeof body.fileName === 'string' && body.fileName.trim()
          ? body.fileName.trim()
          : 'Uploaded_Drawing.pdf';
      const totalPages =
        typeof body.totalPages === 'number' && Number.isFinite(body.totalPages) && body.totalPages > 1
          ? Math.floor(body.totalPages)
          : 2;

      const parts: Array<
        | { inlineData: { mimeType: string; data: string } }
        | { text: string }
      > = [];

      if (typeof body.pdfBase64 === 'string' && body.pdfBase64.trim().length > 0) {
        parts.push({
          inlineData: {
            mimeType: 'application/pdf',
            data: body.pdfBase64.trim(),
          },
        });
      } else if (Array.isArray(body.pageImages) && body.pageImages.length > 0) {
        const firstImg = body.pageImages[0];
        if (
          firstImg &&
          typeof firstImg.data === 'string' &&
          firstImg.data.trim().length > 0 &&
          typeof firstImg.mimeType === 'string'
        ) {
          parts.push({
            inlineData: {
              mimeType: firstImg.mimeType,
              data: firstImg.data.trim(),
            },
          });
        }
      }

      const cachedSummaryText =
        typeof body.cachedSummaryText === 'string'
          ? body.cachedSummaryText.trim().slice(0, 8000)
          : '';

      if (cachedSummaryText) {
        if (isDevMockReplayEnabled(body.mockReplay)) {
          res.json({ summaryText: cachedSummaryText, usage: createEmptyAuditUsage() });
          return;
        }
        const userKey = getClientIp(req);
        const rate = auditRateLimiter.check(userKey);
        if (!rate.allowed) {
          res.setHeader('Retry-After', String(rate.retryAfterSec));
          res.status(429).json({
            error: buildAuditRateLimitError(rate.retryAfterSec),
          });
          return;
        }
        const auditSessionToken = createAuditSessionToken(userKey, totalPages);
        res.json({
          summaryText: cachedSummaryText,
          auditSessionToken,
          usage: createEmptyAuditUsage(),
        });
        return;
      }

      if (parts.length === 0) {
        res.status(400).json({
          error: 'Sheet 1 PDF or image is required to extract drawing context.',
        });
        return;
      }

      if (isDevMockReplayEnabled(body.mockReplay)) {
        const titleBlock = `[Dev Replay] Drawing ${fileName}, Sheet 1 of ${totalPages}, units MM, third-angle projection.`;
        const definedDatums = 'Datums A, B, C defined on Sheet 1.';
        const generalNotes = 'General notes and CAD model reference present on Sheet 1.';
        const defaultTolerances = 'Default tolerances defined on Sheet 1 title block/notes.';
        const summaryText = [
          `Title Block: ${titleBlock}`,
          `Defined Datums: ${definedDatums}`,
          `General Notes: ${generalNotes}`,
          `Default Tolerances: ${defaultTolerances}`,
        ].join('\n');

        res.json({
          titleBlock,
          definedDatums,
          generalNotes,
          defaultTolerances,
          summaryText,
          usage: createEmptyAuditUsage(),
        });
        return;
      }

      const userKey = getClientIp(req);
      const rate = auditRateLimiter.check(userKey);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        res.status(429).json({
          error: buildAuditRateLimitError(rate.retryAfterSec),
        });
        return;
      }
      const createdSession = createAuditSession(userKey, totalPages);
      const auditSessionToken = createdSession.token;
      sheet1Session = createdSession.session;

      const sheet1ExtractedText = sanitizeExtractedPageText(body.pageText);
      const sheet1ExtractedBlock = sheet1ExtractedText
        ? `\n\n=== EXTRACTED PDF TEXT LAYER (SHEET 1) ===\nTrust this extracted text from pdf.js for exact numbers, part numbers, revisions, default tolerances, and general notes.\n${sheet1ExtractedText}\n=== END EXTRACTED PDF TEXT LAYER ===`
        : '';

      parts.push({
        text: `Extract a concise, strictly factual engineering context summary from Sheet 1 of ${totalPages} of "${fileName}".${sheet1ExtractedBlock}
Capture ONLY what is explicitly printed on Sheet 1 for these four sections:
1. Title Block (title, part number, revision, drawing number, standard, units, projection, material, weight, scale, sheet count, dates, approvals)
2. Defined Datums (every datum feature symbol and datum target defined on Sheet 1 and which feature it attaches to)
3. General Notes (all numbered/general notes, material/finish/process specifications, and 3D CAD references)
4. Default Tolerances (title block tolerance table, general linear/angular/radius tolerances, ISO 2768 callouts, or general/unspecified profile tolerances)

Do not invent anything not visible on Sheet 1. If a section is absent on Sheet 1, explicitly state "None defined on Sheet 1".`,
      });

      const ai = getGeminiClient();
      const callStartedAt = Date.now();
      const response = await generateStructuredJsonWithRetry(
        ai,
        parts,
        ThinkingLevel.MEDIUM,
        'You are a Senior Mechanical Engineer extracting governing drawing metadata from Sheet 1 of a multi-sheet engineering drawing so continuation sheets can be audited accurately without false missing-context findings.',
        SHEET1_SUMMARY_SCHEMA,
      );
      const usage = extractAndLogUsageMetadata(response, {
        route: '/api/audit/sheet1-summary',
        fileName,
        sheet: 1,
        durationMs: Date.now() - callStartedAt,
      });
      sheet1GotGeminiResponse = true;
      sheet1Session.hasGeminiResponse = true;

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        res.status(502).json({ error: 'The model returned an empty Sheet 1 summary response.' });
        return;
      }

      const parsed = parseModelJsonResponse<{
        titleBlock?: string;
        definedDatums?: string;
        generalNotes?: string;
        defaultTolerances?: string;
      }>(rawText);

      const titleBlock = (parsed.titleBlock ?? '').trim() || 'None defined on Sheet 1';
      const definedDatums = (parsed.definedDatums ?? '').trim() || 'None defined on Sheet 1';
      const generalNotes = (parsed.generalNotes ?? '').trim() || 'None on Sheet 1';
      const defaultTolerances = (parsed.defaultTolerances ?? '').trim() || 'None defined on Sheet 1';

      const summaryText = [
        `Title Block: ${titleBlock}`,
        `Defined Datums: ${definedDatums}`,
        `General Notes: ${generalNotes}`,
        `Default Tolerances: ${defaultTolerances}`,
      ].join('\n');

      res.json({
        titleBlock,
        definedDatums,
        generalNotes,
        defaultTolerances,
        summaryText,
        auditSessionToken,
        usage,
      });
    } catch (err) {
      if (!sheet1GotGeminiResponse) {
        releaseSessionSlotIfUnused(sheet1Session);
      }
      console.error('[Drawing Audit API] /api/audit/sheet1-summary failed:', err);
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    } finally {
      activeAuditCount = Math.max(0, activeAuditCount - 1);
    }
  });

  app.post('/api/audit/reconcile', async (req: Request, res: Response) => {
    if (MAX_CONCURRENT_AUDITS > 0 && activeAuditCount >= MAX_CONCURRENT_AUDITS) {
      res.setHeader('Retry-After', '10');
      res.status(503).json({
        error: 'The audit server is currently at capacity. Please retry in a few seconds.',
      });
      return;
    }

    const reconcileBodyForQuota = (req.body ?? {}) as ReconcileFindingsRequestBody;
    const isReconcileDevReplay = isDevMockReplayEnabled(reconcileBodyForQuota.mockReplay);
    const hasReconcileFindings =
      Array.isArray(reconcileBodyForQuota.findings) && reconcileBodyForQuota.findings.length > 0;
    let reconcileQuotaUserKey: string | null = null;
    let reconcileSession: AuditSessionRecord | null = null;
    let reconcileGotGeminiResponse = false;

    if (!isReconcileDevReplay && hasReconcileFindings) {
      const userKey = getClientIp(req);
      const matchedSession = consumeAuditSessionReconcile(extractAuditSessionToken(req), userKey);
      if (matchedSession) {
        reconcileSession = matchedSession;
        reconcileQuotaUserKey = userKey;
      } else {
        const rate = auditRateLimiter.check(userKey);
        if (!rate.allowed) {
          res.setHeader('Retry-After', String(rate.retryAfterSec));
          res.status(429).json({
            error: buildAuditRateLimitError(rate.retryAfterSec),
          });
          return;
        }
        reconcileQuotaUserKey = userKey;
      }
    }

    activeAuditCount += 1;
    try {
      const body = (req.body ?? {}) as ReconcileFindingsRequestBody;
      const selectedStandard = resolveAuditStandard(body.standard);
      const isAssembly = Boolean(body.isAssembly);
      const isWelded = isAssembly && Boolean(body.isWelded);
      const activeWeldingStandard = isWelded ? resolveWeldingStandard(body.weldingStandard) : null;
      const drawingName =
        typeof body.drawingName === 'string' && body.drawingName.trim()
          ? body.drawingName.trim()
          : typeof body.fileName === 'string' && body.fileName.trim()
            ? body.fileName.trim()
            : 'Uploaded_Drawing.pdf';
      const totalPages =
        typeof body.totalPages === 'number' && Number.isFinite(body.totalPages) && body.totalPages > 1
          ? Math.floor(body.totalPages)
          : 2;
      const inputFindings = Array.isArray(body.findings) ? body.findings : [];
      const suppressedFindings = Array.isArray(body.suppressedFindings)
        ? body.suppressedFindings
        : [];
      const normalizedDefinedDatums = normalizeDefinedDatums(body.definedDatums, 1, totalPages);
      const normalizedFeatureControlFrames = normalizeFeatureControlFrames(
        body.featureControlFrames,
        1,
        totalPages,
      );

      if (inputFindings.length === 0) {
        const deterministicOnlyFindings = appendDatumAndFcfConstraintFindings(
          [] as ReconcileFindingInput[],
          normalizedDefinedDatums,
          normalizedFeatureControlFrames,
          selectedStandard,
          {
            checkUndefinedDatums: true,
            sheet1Summary: body.sheet1Summary,
          },
        );
        const summary =
          deterministicOnlyFindings.length > 0
            ? `Completed ${selectedStandard} review across all ${totalPages} drawing sheets, identifying ${deterministicOnlyFindings.length} datum/constraint ${deterministicOnlyFindings.length === 1 ? 'finding' : 'findings'}.`
            : `Completed ${selectedStandard} review across all ${totalPages} drawing sheets with no actionable issues identified.`;
        res.json({
          findings: deterministicOnlyFindings,
          suppressedFindings,
          executive_summary: summary,
          markdown: formatMarkdownReport(
            drawingName,
            summary,
            deterministicOnlyFindings,
            activeWeldingStandard,
          ),
          usage: createEmptyAuditUsage(),
        });
        return;
      }

      const findingsById = new Map<string, ReconcileFindingInput>();
      for (const item of inputFindings) {
        if (item && typeof item.id === 'string' && item.id.trim()) {
          findingsById.set(item.id, item);
        }
      }

      const compactFindings = inputFindings.map((f) => ({
        id: f.id,
        priority: f.priority,
        pageNumber: f.pageNumber,
        location: f.location,
        category: f.category,
        auditScope: f.auditScope ?? 'gdt',
        asmeCitation: f.asmeCitation ?? '',
        costImpact: Boolean(f.costImpact),
        description: f.description,
        impact: f.impact,
        recommendedFix: f.recommendedFix,
      }));

      const sheet1Block =
        typeof body.sheet1Summary === 'string' && body.sheet1Summary.trim().length > 0
          ? `\n=== SHEET 1 DRAWING CONTEXT ===\n${body.sheet1Summary.trim()}\n=== END SHEET 1 CONTEXT ===\n`
          : '';

      const crossSheetDatumsBlock =
        normalizedDefinedDatums.length > 0
          ? `\n=== DEFINED DATUMS ACROSS ALL SHEETS ===\n${normalizedDefinedDatums
              .map((d) => `Datum ${d.label} (${d.geometryType}) on Sheet ${d.pageNumber} (${d.location})`)
              .join('\n')}\n=== END DEFINED DATUMS ===\n`
          : '';

      const rulebookLabel = activeWeldingStandard
        ? `${selectedStandard} + ${activeWeldingStandard}`
        : isAssembly
          ? `${selectedStandard} (Assembly)`
          : selectedStandard;

      if (isDevMockReplayEnabled(body.mockReplay)) {
        const activeRulebook = RULEBOOKS[selectedStandard];
        const activeWelding = activeWeldingStandard ? WELDING_RULEBOOKS[activeWeldingStandard] : null;
        const seenSignatures = new Set<string>();
        const dedupedFindings: ReconcileFindingInput[] = [];

        for (const original of inputFindings) {
          const sig = `${original.category.toLowerCase()}::${original.description
            .toLowerCase()
            .replace(/\s+/g, ' ')
            .trim()}`;
          if (seenSignatures.has(sig)) continue;
          seenSignatures.add(sig);

          const origCitation =
            typeof original.asmeCitation === 'string' && original.asmeCitation.trim()
              ? original.asmeCitation.trim()
              : undefined;
          const origCitationVerified = origCitation
            ? isCitationInRulebooks(origCitation, activeRulebook, activeWelding)
            : false;
          const isUnverified = Boolean(
            original.unverifiedCitation || (origCitation && !origCitationVerified),
          );

          dedupedFindings.push({
            ...original,
            asmeCitation: isUnverified ? undefined : origCitation,
            ...(isUnverified ? { unverifiedCitation: true } : { unverifiedCitation: undefined }),
          });
        }

        const guardedReplayFindings = applyReconcileGuard(inputFindings, dedupedFindings).findings;
        guardedReplayFindings.sort((a, b) => {
          const priorityDelta = PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority);
          if (priorityDelta !== 0) return priorityDelta;
          return a.pageNumber - b.pageNumber;
        });

        const checkedReplayFindings = appendDatumAndFcfConstraintFindings(
          guardedReplayFindings,
          normalizedDefinedDatums,
          normalizedFeatureControlFrames,
          selectedStandard,
          {
            checkUndefinedDatums: true,
            sheet1Summary: body.sheet1Summary,
          },
        );

        const executiveSummary = `Dev mock/replay reconciliation completed across all ${totalPages} sheets (${rulebookLabel}), retaining ${checkedReplayFindings.length} deduplicated ${checkedReplayFindings.length === 1 ? 'finding' : 'findings'} without using Gemini API credits.`;
        const markdown = formatMarkdownReport(
          drawingName,
          executiveSummary,
          checkedReplayFindings,
          activeWeldingStandard,
        );

        res.json({
          findings: checkedReplayFindings,
          suppressedFindings,
          executive_summary: executiveSummary,
          markdown,
          usage: createEmptyAuditUsage(),
        });
        return;
      }

      const ai = getGeminiClient();
      const resolvedReasoningDepth = body.reasoningDepth === 'deep' ? 'deep' : 'standard';
      const thinkingLevel =
        resolvedReasoningDepth === 'deep' ? ThinkingLevel.HIGH : ThinkingLevel.MEDIUM;

      const callStartedAt = Date.now();
      const response = await generateStructuredJsonWithRetry(
        ai,
        [
          {
            text: `You are performing the final cross-sheet reconciliation pass for the ${totalPages}-sheet engineering drawing "${drawingName}" audited against ${rulebookLabel}.
${sheet1Block}${crossSheetDatumsBlock}
Below are all raw findings collected sheet-by-sheet (${compactFindings.length} total):
${JSON.stringify(compactFindings, null, 2)}

Tasks:
1. Remove duplicate findings (the same underlying issue flagged multiple times across sheets or within a sheet). Keep the single clearest, most accurate finding ID; if a kept finding applies to multiple sheets, optionally include a concise entry in "updates" so its location/description notes all affected sheets.
2. Remove contradictions:
   - Drop any finding from Sheet 2+ that claims a title block entry, datum, general note, or default tolerance is missing when Sheet 1 Context shows it is already defined on Sheet 1.
   - Drop any finding claiming a datum is undefined on one sheet if the Defined Datums Across All Sheets list shows that datum is defined on another sheet of the drawing set.
   - Where two findings directly contradict each other, drop the erroneous/weaker finding and keep the technically sound one.
3. Preserve every genuine, distinct engineering finding—do NOT drop valid unique findings just to shorten the list.
4. Return exact original IDs in "keepIds" (never invent new IDs), optional refinements in "updates", and finally write "executive_summary" as a single clean prose paragraph (2-4 sentences, no bullet points or newlines) whose counts and claims strictly match the final retained findings in "keepIds".`,
          },
        ],
        thinkingLevel,
        'You are a meticulous Senior Mechanical Engineer reconciling multi-sheet drawing audit findings to eliminate duplicates and contradictions while preserving every genuine unique engineering finding.',
        RECONCILE_FINDINGS_SCHEMA,
      );
      const usage = extractAndLogUsageMetadata(response, {
        route: '/api/audit/reconcile',
        fileName:
          typeof body.fileName === 'string' && body.fileName.trim()
            ? body.fileName.trim()
            : drawingName,
        sheet: 'all',
        durationMs: Date.now() - callStartedAt,
      });
      reconcileGotGeminiResponse = true;
      if (reconcileSession) {
        reconcileSession.hasGeminiResponse = true;
      }

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        res.status(502).json({ error: 'The model returned an empty reconciliation response.' });
        return;
      }

      const parsed = parseModelJsonResponse<{
        keepIds?: string[];
        updates?: Array<{
          id?: string;
          priority?: AuditPriority;
          location?: string;
          description?: string;
          impact?: string;
          recommendedFix?: string;
        }>;
        executive_summary?: string;
      }>(rawText);

      if (!Array.isArray(parsed.keepIds)) {
        res.status(502).json({ error: 'Invalid reconciliation response structure.' });
        return;
      }

      const updatesById = new Map<
        string,
        {
          priority?: AuditPriority;
          location?: string;
          description?: string;
          impact?: string;
          recommendedFix?: string;
        }
      >();
      if (Array.isArray(parsed.updates)) {
        for (const u of parsed.updates) {
          if (u && typeof u.id === 'string' && u.id.trim()) {
            updatesById.set(u.id, u);
          }
        }
      }

      const activeRulebook = RULEBOOKS[selectedStandard];
      const activeWelding = activeWeldingStandard ? WELDING_RULEBOOKS[activeWeldingStandard] : null;
      const seenIds = new Set<string>();
      const reconciledFindings: ReconcileFindingInput[] = [];
      for (const id of parsed.keepIds) {
        if (typeof id !== 'string' || seenIds.has(id)) continue;
        const original = findingsById.get(id);
        if (!original) continue;
        seenIds.add(id);

        const update = updatesById.get(id);
        const nextPriority: AuditPriority =
          update?.priority && PRIORITY_ORDER.includes(update.priority)
            ? update.priority
            : original.priority;

        const origCitation =
          typeof original.asmeCitation === 'string' && original.asmeCitation.trim()
            ? original.asmeCitation.trim()
            : undefined;
        const origCitationVerified = origCitation
          ? isCitationInRulebooks(origCitation, activeRulebook, activeWelding)
          : false;
        const isUnverified = Boolean(
          original.unverifiedCitation || (origCitation && !origCitationVerified),
        );

        reconciledFindings.push({
          ...original,
          asmeCitation: isUnverified ? undefined : origCitation,
          ...(isUnverified ? { unverifiedCitation: true } : { unverifiedCitation: undefined }),
          priority: nextPriority,
          location:
            typeof update?.location === 'string' && update.location.trim()
              ? update.location.trim()
              : original.location,
          description:
            typeof update?.description === 'string' && update.description.trim()
              ? update.description.trim()
              : original.description,
          impact:
            typeof update?.impact === 'string' && update.impact.trim()
              ? update.impact.trim()
              : original.impact,
          recommendedFix:
            typeof update?.recommendedFix === 'string' && update.recommendedFix.trim()
              ? update.recommendedFix.trim()
              : original.recommendedFix,
        });
      }

      const reconcileGuard = applyReconcileGuard(inputFindings, reconciledFindings);
      const guardedReconciledFindings = reconcileGuard.findings;
      if (reconcileGuard.keptFewerThanHalf) {
        console.warn(
          `[Drawing Audit API] /api/audit/reconcile kept fewer than half of input findings (input=${reconcileGuard.inputCount}, modelKept=${reconcileGuard.modelKeptCount}, finalKept=${reconcileGuard.keptCount}, restoredCodeGenerated=${reconcileGuard.restoredIds.length})`,
        );
      }

      guardedReconciledFindings.sort((a, b) => {
        const priorityDelta = PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority);
        if (priorityDelta !== 0) return priorityDelta;
        return a.pageNumber - b.pageNumber;
      });

      const finalReconciledFindings = appendDatumAndFcfConstraintFindings(
        guardedReconciledFindings,
        normalizedDefinedDatums,
        normalizedFeatureControlFrames,
        selectedStandard,
        {
          checkUndefinedDatums: true,
          sheet1Summary: body.sheet1Summary,
        },
      );

      const baseExecutiveSummary =
        normalizeSingleParagraph(parsed.executive_summary ?? '') ||
        `Completed ${rulebookLabel} review across all ${totalPages} drawing sheets, identifying ${finalReconciledFindings.length} actionable ${finalReconciledFindings.length === 1 ? 'finding' : 'findings'}.`;
      const executiveSummary = appendReconcileSummaryNote(
        baseExecutiveSummary,
        reconcileGuard.summaryNote,
      );

      const markdown = formatMarkdownReport(
        drawingName,
        executiveSummary,
        finalReconciledFindings,
        activeWeldingStandard,
      );

      res.json({
        findings: finalReconciledFindings,
        suppressedFindings,
        executive_summary: executiveSummary,
        markdown,
        usage,
      });
    } catch (err) {
      if (!reconcileGotGeminiResponse) {
        if (reconcileSession) {
          releaseSessionSlotIfUnused(reconcileSession);
        } else if (reconcileQuotaUserKey) {
          auditRateLimiter.release(reconcileQuotaUserKey);
        }
      }
      console.error('[Drawing Audit API] /api/audit/reconcile failed:', err);
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    } finally {
      activeAuditCount = Math.max(0, activeAuditCount - 1);
    }
  });

  const benchmarksDir = path.resolve(process.cwd(), 'audit-reports', 'benchmarks');
  const VALID_DECISIONS = new Set(['accepted', 'rejected', 'false_positive']);

  app.get('/api/benchmarks', (_req: Request, res: Response) => {
    try {
      if (!fs.existsSync(benchmarksDir)) {
        res.json({ benchmarks: [] });
        return;
      }
      const files = fs
        .readdirSync(benchmarksDir)
        .filter((name) => name.endsWith('.json') && /^[a-zA-Z0-9_.-]+$/.test(name));
      const benchmarks: Array<Record<string, unknown>> = [];
      for (const name of files) {
        const fullPath = path.resolve(benchmarksDir, name);
        if (!fullPath.startsWith(benchmarksDir + path.sep)) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf-8')) as Record<string, unknown>;
          benchmarks.push({
            id: parsed.id ?? name.replace(/\.json$/i, ''),
            savedAt: parsed.savedAt ?? null,
            fileName: parsed.fileName ?? '',
            drawingName: parsed.drawingName ?? '',
            rulebookVersion: parsed.rulebookVersion ?? '',
            verdict: parsed.verdict ?? null,
            decisionCounts: parsed.decisionCounts ?? null,
            findingsCount: Array.isArray(parsed.findings) ? parsed.findings.length : 0,
          });
        } catch {
          // Skip malformed benchmark file
        }
      }
      benchmarks.sort((a, b) => String(b.savedAt ?? '').localeCompare(String(a.savedAt ?? '')));
      res.json({ benchmarks });
    } catch (err) {
      console.error('[Drawing Audit API] GET /api/benchmarks failed:', err);
      res.status(500).json({ error: 'Unable to read benchmark set.' });
    }
  });

  app.post('/api/benchmarks', (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_BENCHMARK_BODY_BYTES) {
        res.status(413).json({ error: 'Benchmark payload exceeds 1 MB limit.' });
        return;
      }
      const fileName =
        typeof body.fileName === 'string' ? body.fileName.trim().slice(0, 256) : '';
      const drawingName =
        typeof body.drawingName === 'string' && body.drawingName.trim()
          ? body.drawingName.trim().slice(0, 256)
          : fileName;
      const rulebookVersion =
        typeof body.rulebookVersion === 'string' ? body.rulebookVersion.trim().slice(0, 128) : '';

      if (!fileName || !rulebookVersion || !Array.isArray(body.findings)) {
        res.status(400).json({
          error: 'fileName, rulebookVersion, and findings array are required to save a benchmark.',
        });
        return;
      }

      if (body.findings.length > 500) {
        res.status(400).json({ error: 'Benchmark payload exceeds maximum of 500 findings.' });
        return;
      }

      const sanitizedFindings = body.findings.map((raw, idx) => {
        const f = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        const priority: AuditPriority =
          typeof f.priority === 'string' && PRIORITY_ORDER.includes(f.priority as AuditPriority)
            ? (f.priority as AuditPriority)
            : 'P2';
        const reviewDecision: FindingReviewDecision | undefined =
          typeof f.reviewDecision === 'string' && VALID_DECISIONS.has(f.reviewDecision)
            ? (f.reviewDecision as FindingReviewDecision)
            : undefined;
        return {
          id:
            typeof f.id === 'string' && f.id.trim()
              ? f.id.trim().slice(0, 128)
              : `finding-${idx + 1}`,
          priority,
          pageNumber:
            typeof f.pageNumber === 'number' && Number.isFinite(f.pageNumber) && f.pageNumber >= 1
              ? Math.floor(f.pageNumber)
              : 1,
          location: typeof f.location === 'string' ? f.location.trim().slice(0, 256) : 'General',
          description:
            typeof f.description === 'string' ? f.description.trim().slice(0, 2000) : '',
          impact: typeof f.impact === 'string' ? f.impact.trim().slice(0, 1000) : '',
          recommendedFix:
            typeof f.recommendedFix === 'string' ? f.recommendedFix.trim().slice(0, 1000) : '',
          ...(typeof f.asmeCitation === 'string' && f.asmeCitation.trim()
            ? { asmeCitation: f.asmeCitation.trim().slice(0, 128) }
            : {}),
          ...(f.unverifiedCitation === true ? { unverifiedCitation: true } : {}),
          costImpact: Boolean(f.costImpact),
          category:
            typeof f.category === 'string' && f.category.trim()
              ? f.category.trim().slice(0, 128)
              : 'General',
          ...(f.auditScope === 'gdt' || f.auditScope === 'welding'
            ? { auditScope: f.auditScope }
            : {}),
          ...(reviewDecision ? { reviewDecision } : {}),
        };
      });

      const decisionCounts = {
        accepted: sanitizedFindings.filter((f) => f.reviewDecision === 'accepted').length,
        rejected: sanitizedFindings.filter((f) => f.reviewDecision === 'rejected').length,
        falsePositive: sanitizedFindings.filter((f) => f.reviewDecision === 'false_positive').length,
        unreviewed: sanitizedFindings.filter((f) => !f.reviewDecision).length,
      };

      const verdict = getExecutiveVerdict(sanitizedFindings);

      const savedAt = new Date().toISOString();
      const baseSlug =
        fileName
          .replace(/\.pdf$/i, '')
          .replace(/[^a-zA-Z0-9_-]+/g, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 48) || 'drawing';
      const uniqueSuffix = `${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      const benchmarkId = `bm_${baseSlug}_${uniqueSuffix}`;
      const outputFileName = `${benchmarkId}.json`;

      fs.mkdirSync(benchmarksDir, { recursive: true });
      const existingBenchmarkFiles = fs
        .readdirSync(benchmarksDir)
        .filter((name) => name.endsWith('.json'));
      if (existingBenchmarkFiles.length >= MAX_BENCHMARK_FILES) {
        res.status(507).json({
          error: `Benchmark storage limit reached (maximum ${MAX_BENCHMARK_FILES} files).`,
        });
        return;
      }
      const outputPath = path.resolve(benchmarksDir, outputFileName);
      if (!outputPath.startsWith(benchmarksDir + path.sep)) {
        res.status(400).json({ error: 'Invalid benchmark file path.' });
        return;
      }

      const record = {
        id: benchmarkId,
        savedAt,
        fileName,
        drawingName,
        rulebookVersion,
        ruleCount:
          typeof body.ruleCount === 'number' && Number.isFinite(body.ruleCount)
            ? Math.max(0, Math.min(5000, Math.floor(body.ruleCount)))
            : 0,
        pageCount:
          typeof body.pageCount === 'number' && Number.isFinite(body.pageCount)
            ? Math.max(1, Math.min(500, Math.floor(body.pageCount)))
            : 1,
        modelUsed:
          typeof body.modelUsed === 'string' && body.modelUsed.trim()
            ? body.modelUsed.trim().slice(0, 128)
            : MODEL_NAME,
        analyzedAt:
          typeof body.analyzedAt === 'string' && body.analyzedAt.trim()
            ? body.analyzedAt.trim().slice(0, 64)
            : savedAt,
        isAssembly: Boolean(body.isAssembly),
        isWelded: Boolean(body.isWelded),
        weldingStandard:
          body.weldingStandard === 'AWS A2.4:2007' || body.weldingStandard === 'ISO 2553:2019'
            ? body.weldingStandard
            : null,
        verdict,
        executive_summary:
          typeof body.executive_summary === 'string'
            ? normalizeSingleParagraph(body.executive_summary).slice(0, 4000)
            : '',
        decisionCounts,
        findings: sanitizedFindings,
        ...(body.reasoningDepth === 'standard' || body.reasoningDepth === 'deep'
          ? { reasoningDepth: body.reasoningDepth }
          : {}),
        ...(sanitizeUsageSummary(body.usage) ? { usage: sanitizeUsageSummary(body.usage) } : {}),
      };

      fs.writeFileSync(outputPath, `${JSON.stringify(record, null, 2)}\n`, 'utf-8');

      const totalBenchmarks = fs
        .readdirSync(benchmarksDir)
        .filter((name) => name.endsWith('.json')).length;

      res.status(201).json({
        id: benchmarkId,
        savedAt,
        fileName: outputFileName,
        decisionCounts,
        totalBenchmarks,
      });
    } catch (err) {
      console.error('[Drawing Audit API] POST /api/benchmarks failed:', err);
      res.status(500).json({ error: 'Failed to save drawing to benchmark set.' });
    }
  });

  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const isHmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: !isHmrDisabled,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        maxAge: '1h',
        setHeaders: (res, filePath) => {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      }),
    );
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(
      `Drawing Audit server running on http://0.0.0.0:${port} (model=${MODEL_NAME}, rateLimit=${AUDIT_RATE_LIMIT_MAX}/${Math.round(AUDIT_RATE_LIMIT_WINDOW_MS / 1000)}s, maxConcurrent=${MAX_CONCURRENT_AUDITS})`,
    );
    for (const digest of Object.values(RULEBOOKS)) {
      console.log(
        `[rulebook] standard="${digest.standard}" rules=${digest.ruleCount} systemInstructionChars=${digest.systemInstruction.length}`,
      );
    }
    for (const welding of Object.values(WELDING_RULEBOOKS)) {
      console.log(
        `[rulebook] weldingStandard="${welding.standard}" rules=${welding.ruleCount} digestChars=${welding.digestText.length}`,
      );
    }
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down Drawing Audit server gracefully...`);
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 15_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start Drawing Audit server:', err);
  process.exit(1);
});
