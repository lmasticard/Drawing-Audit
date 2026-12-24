# Changelog

All notable changes to **Drawing Audit** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

---

## [Unreleased] - 2026-12-24

### Changed

- Updated `DEFAULT_GEMINI_MODEL` in `src/constants/model.ts` (plus `.env.example` and `SELF_HOSTING.md`) from `gemini-4-hydrogen` to `gemini-helium`.

### Fixed

- Preserved `suppressedFindings` returned by `POST /api/audit/reconcile` in `postReconcileFindingsRequest()` (`src/services/drawingAudit.ts`).
- Tightened `tileBounds` numeric validation (`xMin`, `yMin`, `xMax`, `yMax`) and corrected the tile-only prompt fallback in `POST /api/audit` (`server.ts`).
- Added explicit `404` / `NOT_FOUND` handling in `extractApiError()` (`server.ts`) naming the configured model.

---

## [Unreleased] - 2026-12-23

### Added

- **Deterministic PDF Text-Layer Facts, Finding Policy & Cross-Drawing Batch Checks**
  - Added pure TypeScript post-processing modules with zero DOM/Node runtime dependencies:
    - `src/lib/sheetFacts.ts`: Detects ISO `A0`–`A4` and `ANSI A`–`E` physical sheet sizes from PDF page dimensions, extracts title block fields (`SIZE`, `SHEET`, `PART NUMBER`, `TITLE`, `REVISION`, `SCALE`), units notes, tolerancing standard callouts, 3D model authority notes (including referenced model part numbers), and opposite-hand/mirrored notes; propagates document-level fields across multi-sheet sets (`applyDocumentLevelFacts`); and formats an authoritative `TEXT-LAYER FACTS` prompt block (`formatSheetFactsForPrompt`).
    - `src/lib/findingPolicy.ts`: Adds `CitationIndex` canonical citation matching, deterministic `applyFindingPolicy` (suppressing unit-only `ASME-Y14.5-2018 4.2.3` findings when a units note is present, keeping bundled multi-issue findings with a `policyNote`, and capping `4.1(b)` or opposite-hand `4.1(a)`/`4.1(b)` `P0` findings at `P1` with a `policyNote`), and `textLayerFindings` for incomplete sheet sets, title-block `SIZE` vs. physical page mismatches, and mismatched 3D model part numbers.
    - `src/lib/batchChecks.ts`: Runs cross-drawing batch checks (`runBatchChecks`) to flag duplicate part number + revision conflicts (`P1` for distinct drawings, `P2` for duplicate uploads), identical titles shared across different part numbers (`P2`), and incomplete sheet sets (`P1`).
  - Wired untrimmed PDF.js `sheetInput` per sheet (plus `allSheetInputs` on sheet 1 of multi-sheet uploads) from `src/services/drawingAudit.ts` to `POST /api/audit`, injected authoritative sheet facts into the audit prompt, returned `sheetFacts` and `suppressedFindings`, and preserved `source: 'text-layer'` findings and `suppressedFindings` through `POST /api/audit/reconcile`.
  - Updated `FindingsList` (`src/components/FindingsList.tsx`) to display `finding.policyNote` in muted text beneath adjusted findings and added a collapsed **"Removed by text-layer check (N)"** section listing suppressed findings with their reasons.
  - Updated `BatchQueuePanel` (`src/components/BatchQueuePanel.tsx`) to run `runBatchChecks` once two or more drawings complete, display a **"Cross-drawing checks"** box above the queue, and include its issues in the combined batch Markdown export.

- **Per-Batch Analysis Depth Control & Token Usage Reporting**
  - Replaced hardcoded high thinking depth with a per-batch **Analysis depth** toggle (`Standard` [default, `MEDIUM` thinking] vs. `Deep` [`HIGH` thinking]) in `DrawingUploadWorkspace`, persisted in `localStorage`, passed through to `/api/audit` and `/api/audit/reconcile` (with Sheet 1 summary remaining at `MEDIUM`), stored on each report, and displayed in the review panel footer.
  - Logged per-call Gemini `usageMetadata` (route, file name, sheet, prompt/cached/thoughts/output/total tokens, duration ms) on `server.ts`, aggregated usage across all calls per drawing in `drawingAudit.ts`, surfaced drawing and batch token totals in the review panel footer and `BatchQueuePanel`, and included usage in JSON exports.

- **Supplementary Audit Rulebook & Decision-Field Prompting**
  - Added `src/data/supplementary-drawing-audit-rulebook.json` (36 rules covering surface texture `ASME Y14.36` / `ISO 21920`, general tolerances `ISO 2768` / `ISO 22081`, and thread callouts `ASME Y14.6` / `B1.1` / `ISO 6410-1` / `ISO 965-1`), filtered by standard family per digest (`ASME Y14.5-2018`: 207 active rules; `ISO 1101:2017`: 182 active rules) with matching `validRuleIds`.
  - Included each rule's `PASS if`, `FAIL if`, and `Default severity` fields in compact rulebook digests and instructed the model to honor default severities and omit rules whose pass condition is satisfied.

- **Multi-Sheet Context, Cross-Sheet Reconciliation & Incremental Revision Audits**
  - Added `POST /api/audit/session` (per-drawing quota session), `POST /api/audit/sheet1-summary` (reusable Sheet 1 title block, datum, note, and tolerance summary injected into sheets 2+), and `POST /api/audit/reconcile` (cross-sheet deduplication and contradiction cleanup guarded by `applyReconcileGuard`).
  - Added structured `definedDatums` and `featureControlFrames` extraction with deterministic undefined-datum checks, Position/Profile DRF constraint checks, title-block completeness checks, and citation validation (`unverifiedCitation`).
  - Added **Revision Diff & Incremental Re-Audit** (`src/utils/revisionDiff.ts`, **"New Rev"** action): hashes each sheet's rendered pixels and text layer to re-audit only changed sheets, carry forward unchanged sheets' findings and reviewer decisions, and filter findings by `New`, `Resolved`, and `Unchanged`.

- **Finding Triage Decisions, JSON Export & Benchmark Persistence**
  - Added per-finding **Accept / Reject / False positive** triage buttons in `FindingsList` that dynamically update the Executive Verdict (`REVISE` vs. `PASS`), persist to `localStorage` and Firestore (`src/services/reviewPersistence.ts`, `firestore.rules`, `firebase-blueprint.json`), and appear in Markdown, PDF, and JSON exports.
  - Added **Export JSON** and **Save to Benchmark** (`GET` / `POST /api/benchmarks` + Firestore) in `AuditExportControls`.

- **Automated Test Suite**
  - Added `npm test` running `src/utils/auditResponseCleanup.test.ts` and `tests/auditPostProcess.test.ts` (40 tests covering response normalization, citation verification, datum/FCF checks, revision diffs, executive verdicts, reconcile guards, usage aggregation, sheet facts, finding policy, text-layer findings, and cross-drawing batch checks).

### Changed

- **Large-Sheet Tiling & JPEG Fallback (`src/services/drawingAudit.ts`, `server.ts`)**
  - Classified sheets with longer side `>= 2300 pt` (A1, A0, ANSI D, ANSI E) as large sheets; smaller sheets keep the existing single-sheet PDF upload path unchanged.
  - For large sheets, continued sending the single-sheet PDF alongside 6 overlapping JPEG tiles (`3 x 2` grid with `10%` overlap, rendered via PDF.js at `150 dpi` and encoded at `image/jpeg` quality `0.9`), attaching normalized fractional `tileBounds` (`xMin`, `yMin`, `xMax`, `yMax`) to each tile entry in `pageImages`.
  - Updated `POST /api/audit` in `server.ts` to accept `pdfBase64` and `pageImages` together, attach `mediaResolution: { level: 'MEDIA_RESOLUTION_HIGH' }` to each tile part, and append zoomed-tile reading and whole-sheet `box_2d` instructions to the audit prompt.
  - Replaced the 64 MP PNG fallback (`renderLoadedPdfPageAsImage`) with a `3000 px` (longer side) overview JPEG plus the same 6 high-resolution JPEG tiles.
- **Phase 1 Post-Port Fixes (`Dockerfile`, `src/services/drawingAudit.ts`, `server.ts`, `src/types/audit.ts`)**
  - Copied `src/lib` into the Docker runtime image (`Dockerfile`), sent `allSheetInputs` on every sheet of multi-sheet audits so sheets 2+ inherit Sheet 1 document-level notes, appended the automatic text-layer policy adjustment sentence to `executive_summary` / `generalAssessment` / Markdown whenever findings are removed, lowered, or added, and updated displayed UI rule counts to `207` (ASME Y14.5-2018) and `182` (ISO 1101:2017).
- **Rulebook Calibration & Cleanup (`src/data/*.json`)**
  - Removed non-drawing metadata rules (`Y145-01-004`, `ISO1101-01-001`, `ISO1101-01-009`), removed standard-figure projection wording from `Y145-01-005`, recalibrated severity/enforcement on `Y145-10-003`, `ISO1101-AA-002`, `AWSA24-15-002`, `ISO2553-03-001`/`03-005`/`03-006`, and `ISO-965-1-2013 11`, and corrected `ISO2553-01-002` citation ID.
- **Modularized Review & Upload Components**
  - Split upload, findings stream, and export controls into dedicated components (`DrawingUploadWorkspace`, `FindingsList`, `AuditExportControls`) and extracted shared server/client cleanup logic into `src/utils/auditResponseCleanup.ts`.

---

## [Unreleased] - 2026-12-01

### Added

- **Self-Hosting Production Package for External Users**
  - Added multi-stage Node 22 Alpine `Dockerfile` (non-root `node` user, built-in `/api/health` `HEALTHCHECK`), `.dockerignore`, `docker-compose.yml`, and comprehensive deployment guide (`SELF_HOSTING.md` + updated `.env.example` and `README.md`) for deploying on VPS, Cloud Run, Railway, Render, or Fly.io.
  - Hardened `server.ts` for external traffic with configurable `GEMINI_MODEL`, per-IP sliding-window rate limiting (`AUDIT_RATE_LIMIT_MAX`, `AUDIT_RATE_LIMIT_WINDOW_MS`), server-wide concurrency capping (`MAX_CONCURRENT_AUDITS`), reverse-proxy support (`TRUST_PROXY`), strict optional CORS origin allowlist (`ALLOWED_ORIGINS`), security response headers, production asset cache headers, and graceful `SIGTERM`/`SIGINT` shutdown.
  - Added optional server-side **Workspace Access Passcode** gate (`APP_ACCESS_CODE`) via `GET /api/auth/status`, `POST /api/auth/verify` (constant-time comparison + brute-force throttling), HMAC-signed Bearer token verification on `POST /api/audit`, and matching `WorkspaceAccessGate` UI (`src/components/WorkspaceAccessGate.tsx`, with tokens held strictly in React memory).
  - Made Google Drive / Firebase integration cleanly optional and configurable for self-hosted deployments (`VITE_ENABLE_GOOGLE_DRIVE=false`, `VITE_DEFAULT_DRIVE_FOLDER_ID`, `VITE_DEFAULT_DRIVE_FOLDER_NAME`, and `VITE_FIREBASE_*` overrides in `src/services/googleAuth.ts` and `src/App.tsx`).
  - Exported reusable `createAuditReportPdfDocument()` helper from `src/utils/exportAuditPdf.ts` so both browser downloads and automated batch report exports share the exact same A4 PDF layout.

---

## [Unreleased] - 2026-11-26

### Added

- **Executive Assessment Header Card & Post-Findings `executive_summary` Schema Ordering**
  - Added an **Executive Assessment Header Card** at the top of the Design Review panel (`src/components/AuditReviewPanel.tsx`) and at the top of exported A4 PDF reports (`src/utils/exportAuditPdf.ts`) before categorized findings:
    - **Dynamic Verdict Banner:** Automatically displays bold **`REVISE (N findings)`** with a red/amber status indicator when `findings.length > 0`, or **`PASS (only p2 and p3 findings)`** with a green status indicator when `findings.length === 0`.
    - **1-Paragraph Assessment Block:** Renders Gemini's `executive_summary` directly beneath the verdict banner as a single, clean prose paragraph with bullet stripping and whitespace normalization.
  - Updated the Gemini structured-output JSON schema (`AUDIT_RESPONSE_SCHEMA` in `server.ts`) with explicit `propertyOrdering: ['drawingName', 'findings', 'executive_summary']` so `executive_summary` is generated strictly *after* the `findings` array, guaranteeing the summary matches the exact detected finding count and details.

- **Batch PDF Processing & Sequential Background Audit Queue**
  - Enabled multi-PDF uploads via both the file picker (`multiple`) and drag-and-drop, allowing users to queue multiple engineering drawings at once or append additional PDFs to an active or completed queue.
  - Added a sequential background queue worker in `src/App.tsx` that audits queued drawings one at a time against the selected audit standard (including the active cascading Assembly / Welded / Welding Standard configuration), continues to the next drawing if any single file fails, and survives switching between the Upload page and the Review workspace.
  - Built `BatchQueuePanel` (`src/components/BatchQueuePanel.tsx`) displaying an overall batch progress bar, aggregated P0–P3 totals, combined batch Markdown export (`Export Batch MD`), `Add PDFs`, `Stop Batch` / `Re-run All`, `Clear All`, and per-drawing live sheet progress, one-click `PDF` report export, `Retry`/`Re-run`, optional Google Drive upload, and `Remove`.
  - Added a compact **Batch Drawing Switcher** bar inside `PdfPreviewWorkspace` (with Previous/Next drawing controls, live status dropdown, and background batch progress indicator) plus a dedicated **Queued** state in `AuditReviewPanel`.

- **Cascading Assembly & Welding Drawing Audit Workflow (Dynamic Rulebook Routing)**
  - Upgraded the front-page configuration beneath the Base GD&T Audit Standard selector into a 3-step cascading workflow with automatic state reset rules:
    - **Step 1 — Assembly Check (Always Visible):** *"Does the uploaded drawing represent an assembly?"* (`Yes` / `No`). Switching to `No` automatically resets and hides Steps 2 and 3.
    - **Step 2 — Welded Assembly Check (Conditionally visible when Assembly = `Yes`):** *"Is the assembly welded?"* (`Yes` / `No`). Switching to `No` automatically resets and hides Step 3.
    - **Step 3 — Welding Standard Check (Conditionally visible when Assembly = `Yes` and Welded = `Yes`):** *"Does the drawing use AWS or ISO welding representation?"* (`AWS A2.4:2007` [246 rules] / `ISO 2553:2019` [74 rules]), allowing independent pairing with either Base GD&T standard (`ASME Y14.5-2018` or `ISO 1101:2017`).
  - Implemented the **Dynamic Rulebook Routing Engine** in `POST /api/audit`:
    - Always loads the selected Base GD&T rulebook (`ASME Y14.5-2018` or `ISO 1101:2017`).
    - When `isAssembly && isWelded`, dynamically appends the chosen welding rulebook (`src/data/aws-a2.4-2007-audit-rulebook.json` or `src/data/iso-2553-2019-audit-rulebook.json`) alongside BOM/balloon parity checks and classifies welding findings with `auditScope: "welding"`.
    - When `isAssembly && !isWelded`, audits against the regular GD&T standard without loading welding rules while explicitly verifying that the **BOM / Parts List** item numbers and quantities match the **balloons** across all drawing views.
  - Added a dedicated **"Welding standard Audit"** section in the Design Review panel, Markdown report, and exported PDF report using the exact same P0–P3 formatting, `citation_id` tags, and canvas overlay numbering (`#N`) as the GD&T audit section.

- **ISO 2553:2019 Welding Drawing Audit Rulebook**
  - Compiled a machine-readable **ISO 2553:2019** (*Welding and allied processes — Symbolic representation on drawings — Welded joints*) audit rulebook (`src/data/iso-2553-2019-audit-rulebook.json`) containing **74 granular auditing rules** (55 `SHALL_MANDATORY`, 15 `SHOULD_RECOMMENDED`, 4 `DEFAULT_INTERPRETATION`, and 12 explicitly flagged forbidden/deprecated rules) tagged by `[SYSTEM A]` (5), `[SYSTEM B]` (4), and `[BOTH SYSTEMS]` (65).
  - Covers Foreword, Introduction, Clauses 1–7, Tables 1–7, and Annexes A–C (`Figure A.1`, `Table B.1`, `Tables C.1–C.2`), including System A dual-reference-line vs. System B single-reference-line segregation, fillet prefixes (`a`, `z`, `z1 × z2`, `s`), intermittent formats (`n × l (e)` vs. `l - p`), deprecated terms (`sealing run`, `weld metal thickness`), Clause 6 joint preparations, and Clause 7 ISO 5817 quality-level designations.

- **AWS A2.4:2007 Welding, Brazing & NDE Drawing Audit Rulebook**
  - Compiled a complete, machine-readable **AWS A2.4:2007** (*Standard Symbols for Welding, Brazing, and Nondestructive Examination*) audit rulebook (`src/data/aws-a2.4-2007-audit-rulebook.json`) containing **246 granular auditing rules** (187 `SHALL_MANDATORY`, 34 `SHOULD_RECOMMENDED`, 25 `DEFAULT_INTERPRETATION`, and 28 explicitly flagged forbidden/deprecated practices).
  - Covers every numbered clause from the Foreword and Clauses 3–16 (General Provisions, Groove, Fillet, Plug, Slot, Spot/Projection, Seam, Edge, Stud, Surfacing, Brazing, and Nondestructive Examination) plus **Annex A Normative Reference Tables** (Table A.1 joint designators, 126 Tables A.2–A.4 process codes, Table A.5 suffixes, Table A.6 NDE codes, Clause 5.5 finishing designators) and **Annex D Commentary drafting traps** (`D5.8`–`D6.12`).

- **Multi-Page Audit Progress Bar**
  - Added an accessible visual progress bar (`role="progressbar"`) beneath the drawing analysis status in the Design Review panel displaying the current processing stage, completed sheet counter (`X / N sheets`), completion percentage, and per-sheet segment indicators for multi-page drawings.
  - Added a matching compact progress bar on the Upload page file summary card when returning to the Upload view while an audit is running.
  - Updated client-side audit orchestration (`src/services/drawingAudit.ts`) and `POST /api/audit` to process multi-page engineering drawing PDFs incrementally sheet-by-sheet with real completion tracking and mid-run cancellation via `AbortController`.

- **Light Mode / Dark Mode Interface Switch**
  - Added a horizontal sliding **Light / Dark** interface switch in the front page header with preference persistence in `localStorage`.
  - Added full dark mode styling across the Upload view, split Review workspace, PDF previewer, Design Review panel, Google Sign-In control, Drive Folder modal, and confirmation modals.

- **Bottom Page-Selector Navigation Bar for PDF Previewer**
  - Added a docked navigation bar at the bottom of the PDF previewer with **Previous Page** and **Next Page** buttons, numbered sheet buttons (with compact ellipsis handling for larger packets and dot indicators on sheets containing findings), and a **Page X of N** dropdown selector.

- **Coordinate-Aware P0–P3 Canvas Findings Overlay**
  - Extended `POST /api/audit` to return validated normalized bounding boxes (`box_2d` on a `0–1000` coordinate scale) for localized drawing findings.
  - Implemented a canvas-based overlay (`PdfFindingsOverlayCanvas`) rendered over the PDF previewer that highlights P0–P3 findings directly on the drawing with numbered markers (`#N`), priority color coding, bidirectional hover/click selection with the findings list, auto-scroll focus, and a **Markers** toggle (`M` keyboard shortcut).

- **GitHub Documentation & Repository Hygiene**
  - Added `README.md` with workspace screenshots, end-to-end architecture workflow, ASME Y14.5-2018 / ISO 1101:2017 rulebook breakdown, local setup instructions, and roadmap next steps.
  - Added `CHANGELOG.md` in GitHub-flavored Markdown to track ongoing additions and fixes.
  - Excluded copyrighted reference standard PDFs (`public/assets/aistudio/*.pdf`) via `.gitignore` while preserving full app functionality through the compiled JSON rulebooks.

### Fixed

- **Vite Dev Server WebSocket Connection Error (`@vite/client`)**
  - Attached the Express `http.Server` directly to Vite's `ws` / `hmr` options in `middlewareMode` (`server.ts`) so `@vite/client` reuses the active server port instead of attempting to connect to an unreachable standalone port (`24678`).

- **PDF Previewer Viewport Scrolling & Full-Document Zoom**
  - Fixed horizontal viewport clipping on the left edge of wide or zoomed-in engineering drawings in the Review workspace so the full sheet can be scrolled and panned cleanly.
  - Fixed zoom scaling so full drawings fit inside the viewer by setting **Fit Page** as the default zoom preset alongside **Fit Width**, lowering the minimum zoom scale floor to `5%`, expanding zoom steps (`10%–300%`), and tracking intrinsic PDF page rotation and base dimensions per sheet.

---

## [Initial Release]

### Added

- Full-stack Engineering Drawing Audit application built with React 19, TypeScript, Vite 8, Tailwind CSS 4, Express, and `@google/genai`.
- Machine-readable audit rulebooks for **ASME Y14.5-2018** (191 rules) and **ISO 1101:2017** (163 rules) with a dual-standard selector on the Upload page.
- Local `pdfjs-dist` drawing viewer paired with a structured **P0–P3 Design Review** panel featuring severity filters, **Cost impact** filtering, and live keyword search.
- Client-side archival A4 PDF report export (`jsPDF`) and Google Docs-ready Markdown copy/download.
- Optional Google Drive folder sync via Firebase Auth with explicit overwrite confirmation.
