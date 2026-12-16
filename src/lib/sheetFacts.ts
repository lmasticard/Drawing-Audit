/**
 * Deterministic facts read from a drawing sheet's PDF text layer.
 *
 * The vision model misreads small text on large (A0/A1) sheets, so anything that can be
 * read as text (notes, title block fields) is extracted here and handed to the model as
 * ground truth, and used afterwards to correct findings that contradict it.
 *
 * Pure module: no DOM, no Node APIs. Used by the browser (extraction), the server
 * (prompt + finding policy) and the offline re-scoring script.
 */

export interface SheetTextInput {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  /** Text items in PDF.js content order (TextItem.str), untrimmed. */
  items: string[];
}

export interface SheetFacts {
  pageNumber: number;
  /** Physical sheet size from the page box, e.g. "A0", "ANSI B", or null if not a standard size. */
  physicalSize: string | null;
  widthPt: number;
  heightPt: number;
  hasTextLayer: boolean;
  /** Title block "SIZE:" field as written. */
  sizeField: string | null;
  /** Title block sheet number and (if written) sheet count, e.g. "SHEET: 1 OF 3" or "1/3". */
  sheetNumber: number | null;
  sheetCount: number | null;
  partNumber: string | null;
  title: string | null;
  revision: string | null;
  scale: string | null;
  /** Units note text, e.g. "ALL DIMENSIONS IN MM". */
  unitsNote: string | null;
  units: 'mm' | 'in' | null;
  /** Tolerancing standard as written, e.g. "ASME Y14.5" or "ASME Y14.5-2018". */
  toleranceStandard: string | null;
  /** Note giving the 3D model authority over undimensioned geometry, verbatim. */
  modelAuthorityNote: string | null;
  /** Model number named in the model-authority note, when it names one. */
  modelAuthorityPartNumber: string | null;
  /** "Symmetrically opposite (mirrored) from X" style note, verbatim. */
  oppositeHandNote: string | null;
}

const ISO_A_SIZES: Array<[string, number, number]> = [
  ['A0', 2383.94, 3370.39],
  ['A1', 1683.78, 2383.94],
  ['A2', 1190.55, 1683.78],
  ['A3', 841.89, 1190.55],
  ['A4', 595.28, 841.89],
];

const ANSI_SIZES: Array<[string, number, number]> = [
  ['ANSI A', 612, 792],
  ['ANSI B', 792, 1224],
  ['ANSI C', 1224, 1584],
  ['ANSI D', 1584, 2448],
  ['ANSI E', 2448, 3168],
];

export function physicalSheetSize(widthPt: number, heightPt: number): string | null {
  const short = Math.min(widthPt, heightPt);
  const long = Math.max(widthPt, heightPt);
  for (const [name, w, h] of [...ISO_A_SIZES, ...ANSI_SIZES]) {
    if (Math.abs(short - w) <= 6 && Math.abs(long - h) <= 6) {
      return name;
    }
  }
  return null;
}

/** Collapse whitespace; PDF.js often splits one note across several items. */
function joinItems(items: string[]): string {
  return items.join(' ').replace(/\s+/g, ' ').trim();
}

const LABEL_PATTERN =
  /^(TITLE|PART NUMBER|PART NO\.?|P\/N|SIZE|SHEET|SCALE|MATERIAL|DATE|DRAWN|CHECKED|MFG\. APPROVAL|QUALITY APPROVAL|MAJOR REVISION|REVISION|REV|DECLARED WEIGHT|COMPUTED WEIGHT|TOLERANCE STANDARD|FINISH)\s*:?$/i;

function isLabel(token: string): boolean {
  return LABEL_PATTERN.test(token.trim());
}

/**
 * Value of a title block field: the item(s) right after the label item.
 * `maxItems` > 1 joins wrapped values (titles wrap over two or three lines).
 */
function fieldValue(tokens: string[], label: RegExp, maxItems = 1): string | null {
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const inline = token.match(new RegExp(`^${label.source}\\s*:\\s*(.+)$`, 'i'));
    if (inline && inline[inline.length - 1].trim()) {
      return inline[inline.length - 1].trim();
    }
    if (new RegExp(`^${label.source}\\s*:$`, 'i').test(token)) {
      const parts: string[] = [];
      for (let j = i + 1; j < tokens.length && parts.length < maxItems; j += 1) {
        if (isLabel(tokens[j])) break;
        parts.push(tokens[j]);
      }
      const value = parts.join(' ').replace(/\s+/g, ' ').trim();
      if (value) return value;
    }
  }
  return null;
}

/** Some templates put "SEE NOTES" and the weight in the cells read before the title. */
function cleanTitle(value: string | null): string | null {
  if (!value) return null;
  const cleaned = value
    .replace(/^SEE NOTES\s*/i, '')
    .replace(/^\[?\*?\]?\s*\d+(?:\.\d+)?\s*k?g\s*/i, '')
    .trim();
  return cleaned || null;
}

/** Templates that write "REVISION | A" with no colon. */
function bareRevision(tokens: string[]): string | null {
  for (let i = 0; i < tokens.length - 1; i += 1) {
    if (/^(?:MAJOR\s+)?REVISION$/i.test(tokens[i]) && /^[A-Z0-9][A-Z0-9.]{0,3}$/i.test(tokens[i + 1])) {
      return tokens[i + 1];
    }
  }
  return null;
}

function parseSheetField(tokens: string[]): { sheetNumber: number | null; sheetCount: number | null } {
  for (let i = 0; i < tokens.length; i += 1) {
    if (!/^SHEET\s*:$/i.test(tokens[i])) continue;
    const window = tokens.slice(i + 1, i + 4).join(' ');
    const m = window.match(/^(\d+)\s*(?:(?:OF|\/)\s*(\d+))?/i);
    if (m) {
      return {
        sheetNumber: Number(m[1]),
        sheetCount: m[2] ? Number(m[2]) : null,
      };
    }
  }
  return { sheetNumber: null, sheetCount: null };
}

const MODEL_AUTHORITY_PATTERNS: RegExp[] = [
  // "ALL NOMINAL PART GEOMETRY IS DEFINED IN 3D MODEL [1340460] [OF SAME PART NUMBER] ..."
  /[^.]*GEOMETRY\s+IS\s+DEFINED\s+(?:IN|BY)\s+(?:THE\s+)?3D\s+(?:CAD\s+)?MODEL[^.]*\.?/i,
  // "UNMARKED DIMENSIONS TO BE TAKEN FROM SUPPLIED CAD MODEL OF SAME PART NUMBER."
  /[^.]*DIMENSIONS\s+(?:TO\s+BE\s+)?TAKEN\s+FROM\s+(?:THE\s+)?(?:SUPPLIED\s+)?(?:3D\s+|CAD\s+)+MODEL[^.]*\.?/i,
  // "DIMENSIONS REFERENCE 3D MODEL [1580806] FOR DIMENSIONS NOT SHOWN" / "REFER TO 3D MODEL FOR DIMENSIONS NOT SHOWN"
  /[^.]*REFER(?:ENCE)?\s+(?:TO\s+)?(?:THE\s+)?3D\s+(?:CAD\s+)?MODEL[^.]*?DIMENSIONS\s+NOT\s+SHOWN[^.]*\.?/i,
];

function findModelAuthorityNote(text: string): { note: string; modelNumber: string | null } | null {
  for (const pattern of MODEL_AUTHORITY_PATTERNS) {
    const m = text.match(pattern);
    if (m) {
      const note = m[0].replace(/^\s*(?:\d+[.)]|[-–])\s*/, '').trim();
      const num = note.match(/MODEL\s+(\d{5,})/i);
      return { note: note.slice(0, 240), modelNumber: num ? num[1] : null };
    }
  }
  return null;
}

function findUnits(text: string): { note: string; units: 'mm' | 'in' } | null {
  const mm = text.match(
    /(?:UNLESS OTHERWISE SPECIFIED,?\s*)?ALL\s+DIMENSIONS\s+(?:ARE\s+)?IN\s+(?:MM|MILLIMET(?:ER|RE)S?)\b/i,
  );
  if (mm) return { note: mm[0].trim(), units: 'mm' };
  const inch = text.match(
    /(?:UNLESS OTHERWISE SPECIFIED,?\s*)?ALL\s+DIMENSIONS\s+(?:ARE\s+)?IN\s+(?:INCH(?:ES)?|IN\.)/i,
  );
  if (inch) return { note: inch[0].trim(), units: 'in' };
  const generic = text.match(/DIMENSIONS\s+(?:ARE\s+)?IN\s+(MILLIMET(?:ER|RE)S|INCHES)/i);
  if (generic) {
    return { note: generic[0].trim(), units: /MILLI/i.test(generic[1]) ? 'mm' : 'in' };
  }
  return null;
}

export function extractSheetFacts(input: SheetTextInput): SheetFacts {
  const tokens = input.items.map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const text = joinItems(tokens);
  const { sheetNumber, sheetCount } = parseSheetField(tokens);
  const model = findModelAuthorityNote(text);
  const units = findUnits(text);
  const standard = text.match(/ASME\s+Y14\.5(?:M)?(?:\s*[-–]\s*\d{4})?/i);
  const opposite = text.match(
    /[^.|]*(?:SYMMETRICALLY\s+OPPOSITE|OPPOSITE\s+HAND|MIRROR(?:ED)?\s+(?:IMAGE\s+)?(?:OF|FROM))[^.|]{0,120}/i,
  );

  return {
    pageNumber: input.pageNumber,
    physicalSize: physicalSheetSize(input.widthPt, input.heightPt),
    widthPt: input.widthPt,
    heightPt: input.heightPt,
    hasTextLayer: tokens.length >= 20,
    sizeField: fieldValue(tokens, /SIZE/),
    sheetNumber,
    sheetCount,
    partNumber: fieldValue(tokens, /(?:PART NUMBER|PART NO\.?|P\/N)/),
    title: cleanTitle(fieldValue(tokens, /TITLE/, 3)),
    revision: fieldValue(tokens, /(?:MAJOR REVISION|REVISION|REV)/) ?? bareRevision(tokens),
    scale: fieldValue(tokens, /SCALE/),
    unitsNote: units?.note ?? null,
    units: units?.units ?? null,
    toleranceStandard: standard ? standard[0].replace(/\s+/g, ' ') : null,
    modelAuthorityNote: model?.note ?? null,
    modelAuthorityPartNumber: model?.modelNumber ?? null,
    oppositeHandNote: opposite ? opposite[0].trim().slice(0, 200) : null,
  };
}

const DOCUMENT_LEVEL_FIELDS = [
  'partNumber',
  'title',
  'revision',
  'unitsNote',
  'units',
  'toleranceStandard',
  'modelAuthorityNote',
  'modelAuthorityPartNumber',
  'oppositeHandNote',
] as const;

/**
 * Notes and the title block usually appear on sheet 1 only, but govern every sheet of the
 * file. Copy document-level fields to sheets that do not carry them.
 */
export function applyDocumentLevelFacts(pages: SheetFacts[]): SheetFacts[] {
  return pages.map((page) => {
    const merged: SheetFacts = { ...page };
    for (const field of DOCUMENT_LEVEL_FIELDS) {
      if (merged[field] === null) {
        const source = pages.find((p) => p[field] !== null);
        if (source) {
          (merged as unknown as Record<string, unknown>)[field] = source[field];
        }
      }
    }
    return merged;
  });
}

/** Normalised "A0"/"A2"/"B" style size so "A2" in the title block can be compared with the page. */
function normaliseSize(value: string | null): string | null {
  if (!value) return null;
  const v = value.toUpperCase().replace(/\s+/g, '');
  const iso = v.match(/^A[0-4]$/);
  if (iso) return iso[0];
  const ansi = v.match(/^(?:ANSI)?([A-E])$/);
  if (ansi) return `ANSI ${ansi[1]}`;
  return v;
}

export function sizeFieldMismatch(facts: SheetFacts): boolean {
  const written = normaliseSize(facts.sizeField);
  return Boolean(written && facts.physicalSize && written !== facts.physicalSize);
}

/**
 * Text block injected into the prompt. Every line is something the model must not
 * contradict, because it comes from the PDF text layer, not from looking at pixels.
 */
export function formatSheetFactsForPrompt(facts: SheetFacts, totalPagesInFile: number): string {
  if (!facts.hasTextLayer) {
    return `=== SHEET ${facts.pageNumber} TEXT-LAYER FACTS ===
This sheet has no usable PDF text layer (scanned or outlined text). Read all text from the image, and before claiming any note, dimension, or title block entry is missing, look again at the region where it would normally be.`;
  }

  const lines: string[] = [];
  const add = (label: string, value: string | number | null | undefined) => {
    lines.push(`- ${label}: ${value === null || value === undefined || value === '' ? 'NOT FOUND in text layer' : value}`);
  };
  add('Physical sheet size (from page box)', facts.physicalSize ?? `${Math.round(facts.widthPt)} x ${Math.round(facts.heightPt)} pt`);
  add('Title block SIZE field', facts.sizeField);
  add('Title block SHEET field', facts.sheetNumber === null ? null : facts.sheetCount ? `${facts.sheetNumber} of ${facts.sheetCount}` : String(facts.sheetNumber));
  add('Pages in uploaded file', totalPagesInFile);
  add('Part number', facts.partNumber);
  add('Revision', facts.revision);
  add('Scale', facts.scale);
  add('Units note', facts.unitsNote);
  add('Tolerancing standard note', facts.toleranceStandard);
  add('3D model authority note', facts.modelAuthorityNote ? `"${facts.modelAuthorityNote}"` : null);
  if (facts.oppositeHandNote) {
    add('Opposite-hand / mirrored drawing note', `"${facts.oppositeHandNote}"`);
  }

  const rules: string[] = [];
  if (facts.modelAuthorityNote) {
    rules.push(
      '- A 3D model authority note is present. Features whose size or location is not dimensioned are defined by the model, which PASSES ASME-Y14.5-2018 4.1(b). Do not report them as P0. Report a missing dimension only when it is critical to function or inspection and the note does not cover it, at P1 at most.',
    );
  }
  if (facts.unitsNote) {
    rules.push(
      `- The units note "${facts.unitsNote}" is present. That PASSES ASME-Y14.5-2018 4.2.3; do not report the unit note.`,
    );
  }
  if (facts.oppositeHandNote) {
    rules.push(
      '- This is an opposite-hand (mirrored) drawing. Geometry is defined by the referenced drawing. Do not report missing dimensions; at most report (P1) that the source drawing should be referenced with its revision.',
    );
  }
  if (facts.sheetNumber !== null && facts.sheetNumber > totalPagesInFile) {
    rules.push(
      `- The title block says SHEET ${facts.sheetNumber} but the file has ${totalPagesInFile} page(s): earlier sheets are not in this upload. Report ONE finding "incomplete sheet set" instead of reporting missing BOM, notes, or views that would normally be on sheet 1.`,
    );
  }

  return `=== SHEET ${facts.pageNumber} TEXT-LAYER FACTS (read from the PDF text, authoritative) ===
${lines.join('\n')}
${rules.length ? `\nApply these rules:\n${rules.join('\n')}` : ''}
Text-layer facts override what you think you see in the image. Never report as missing a note or title block entry listed above.`;
}
