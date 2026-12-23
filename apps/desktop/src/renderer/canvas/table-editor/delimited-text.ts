import Papa from "papaparse";

import type { DelimitedKind } from "./table-files.js";

/**
 * CSV and TSV text in and out of a table without disturbing the file's own formatting.
 *
 * Papa Parse reads the values. Every row also keeps the exact text it came from, so a row that was
 * not edited is written back byte for byte, and an edited row reuses the original spelling of each
 * field it did not change. New text follows the file's delimiter, quoting style and line endings.
 */

export type LineEnding = "\r\n" | "\n" | "\r";

export interface DelimitedFormat {
  readonly delimiter: string;
  /** The file starts with a UTF-8 byte-order mark. */
  readonly bom: boolean;
  /** Ends lines that the editor adds or moves. */
  readonly lineEnding: LineEnding;
  /** What follows the last row: a line ending, or nothing. */
  readonly finalLineEnding: LineEnding | "";
  /** Every field of the file is quoted, so new fields are quoted too. */
  readonly quoteAll: boolean;
}

/** The text one row came from, without its line ending. */
export interface SourceRow {
  readonly text: string;
  readonly cells: readonly string[];
  readonly lineEnding: LineEnding | "";
}

export interface TableRow {
  /** Stable for the life of the page, so sorting and undo can follow a row. */
  readonly id: number;
  readonly cells: readonly string[];
  /** Absent for rows the editor created. */
  readonly source?: SourceRow;
}

export interface DelimitedTable {
  readonly format: DelimitedFormat;
  readonly rows: readonly TableRow[];
  /** Rows whose quotes do not balance; they still round-trip unchanged until edited. */
  readonly malformedRows: number;
}

const QUOTE = '"';
const BOM = "\uFEFF";
const GUESSED_DELIMITERS = [",", "\t", ";", "|"];
/** Enough rows to recognise the delimiter and quoting style without reading a large file twice. */
const SAMPLE_ROWS = 50;

let nextRowId = 1;

/** A fresh row identity; ids only need to be unique within this page. */
export function createRowId(): number {
  return nextRowId++;
}

export function parseDelimited(text: string, kind: DelimitedKind = "csv"): DelimitedTable {
  const bom = text.startsWith(BOM);
  const body = bom ? text.slice(1) : text;
  const delimiter = kind === "tsv" ? "\t" : guessDelimiter(body);
  const rows: TableRow[] = [];
  let cursor = 0;
  let malformedRows = 0;
  let linebreak: LineEnding = "\n";

  if (body.length > 0) {
    const result = Papa.parse<string[]>(body, {
      delimiter,
      quoteChar: QUOTE,
      escapeChar: QUOTE,
      skipEmptyLines: false,
      step: (row) => {
        const end = row.meta.cursor;
        // After a final line ending Papa reports one more empty row that has no text of its own.
        if (end === cursor && end === body.length && rows.length > 0) return;
        const raw = body.slice(cursor, end);
        cursor = end;
        const lineEnding = trailingLineEnding(raw, row.meta.linebreak);
        if (row.errors.some((error) => error.type === "Quotes")) malformedRows += 1;
        const cells = row.data;
        rows.push({
          id: createRowId(),
          cells,
          source: { text: raw.slice(0, raw.length - lineEnding.length), cells, lineEnding },
        });
      },
    });
    linebreak = asLineEnding(result.meta.linebreak) ?? "\n";
  }

  return {
    format: {
      delimiter,
      bom,
      lineEnding: firstLineEnding(rows) ?? linebreak,
      finalLineEnding: rows.at(-1)?.source?.lineEnding ?? "",
      quoteAll: quotesEveryField(rows, delimiter),
    },
    rows,
    malformedRows,
  };
}

export function serializeDelimited(format: DelimitedFormat, rows: readonly TableRow[]): string {
  const parts: string[] = format.bom ? [BOM] : [];
  const last = rows.length - 1;
  rows.forEach((row, index) => {
    parts.push(serializeRow(format, row));
    // A row keeps its own line ending wherever it moves; the end of the file keeps its own too.
    parts.push(index < last ? row.source?.lineEnding || format.lineEnding : format.finalLineEnding);
  });
  return parts.join("");
}

export function serializeRow(format: DelimitedFormat, row: TableRow): string {
  const source = row.source;
  if (source && sameCells(row.cells, source.cells)) return source.text;
  const original = source ? rawFields(source, format.delimiter) : undefined;
  return row.cells
    .map((value, index) =>
      original && index < original.length && value === source?.cells[index]
        ? (original[index] ?? serializeField(value, format))
        : serializeField(value, format),
    )
    .join(format.delimiter);
}

export function serializeField(value: string, format: Pick<DelimitedFormat, "delimiter" | "quoteAll">): string {
  const needsQuotes = format.quoteAll
    || value.includes(format.delimiter)
    || value.includes(QUOTE)
    || value.includes("\n")
    || value.includes("\r");
  return needsQuotes ? `${QUOTE}${value.replaceAll(QUOTE, QUOTE + QUOTE)}${QUOTE}` : value;
}

export function sameCells(left: readonly string[], right: readonly string[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

/**
 * Split a source row into the exact text of each field, or undefined when that text does not read
 * back as the parsed values (for example, unbalanced quotes), so callers never reuse a wrong span.
 */
export function rawFields(source: SourceRow, delimiter: string): readonly string[] | undefined {
  const fields: string[] = [];
  const text = source.text;
  let start = 0;
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === QUOTE) {
        if (text[index + 1] === QUOTE) index += 1;
        else quoted = false;
      }
    } else if (char === QUOTE && index === start) {
      quoted = true;
    } else if (text.startsWith(delimiter, index)) {
      fields.push(text.slice(start, index));
      index += delimiter.length - 1;
      start = index + 1;
    }
  }
  if (quoted) return undefined;
  fields.push(text.slice(start));
  if (fields.length !== source.cells.length) return undefined;
  return fields.every((field, index) => fieldValue(field) === source.cells[index]) ? fields : undefined;
}

function fieldValue(field: string): string {
  return field.length >= 2 && field.startsWith(QUOTE) && field.endsWith(QUOTE)
    ? field.slice(1, -1).replaceAll(QUOTE + QUOTE, QUOTE)
    : field;
}

/**
 * Pick the delimiter that splits the first rows into the same number of fields (at least two) most
 * often, preferring one whose quotes balance. Papa's own guess gives up on short files with a
 * trailing blank line, so each candidate is tried with Papa and scored here.
 */
function guessDelimiter(body: string): string {
  let best = { delimiter: ",", score: 0 };
  for (const delimiter of GUESSED_DELIMITERS) {
    const sample = Papa.parse<string[]>(body, {
      delimiter,
      preview: SAMPLE_ROWS,
      quoteChar: QUOTE,
      skipEmptyLines: "greedy",
    });
    const counts = new Map<number, number>();
    for (const row of sample.data) counts.set(row.length, (counts.get(row.length) ?? 0) + 1);
    let width = 0;
    let rows = 0;
    for (const [count, frequency] of counts) {
      if (frequency > rows || (frequency === rows && count > width)) {
        width = count;
        rows = frequency;
      }
    }
    if (width < 2 || sample.data.length === 0) continue;
    const balanced = sample.errors.some((error) => error.type === "Quotes") ? 0.5 : 1;
    const score = (rows / sample.data.length) * balanced;
    if (score > best.score) best = { delimiter, score };
  }
  // A single column has no delimiter to find; commas are the natural choice for new columns.
  return best.delimiter;
}

function trailingLineEnding(raw: string, linebreak: string): LineEnding | "" {
  // Papa splits rows on one line ending per file; anything else at the end is part of a field.
  if (linebreak === "\r\n") return raw.endsWith("\r\n") ? "\r\n" : "";
  if (linebreak === "\r") return raw.endsWith("\r") ? "\r" : "";
  return raw.endsWith("\n") ? "\n" : "";
}

function asLineEnding(value: string): LineEnding | undefined {
  return value === "\r\n" || value === "\n" || value === "\r" ? value : undefined;
}

function firstLineEnding(rows: readonly TableRow[]): LineEnding | undefined {
  for (const row of rows) {
    const ending = row.source?.lineEnding;
    if (ending) return ending;
  }
  return undefined;
}

function quotesEveryField(rows: readonly TableRow[], delimiter: string): boolean {
  let fields = 0;
  for (const row of rows.slice(0, SAMPLE_ROWS)) {
    if (!row.source || row.source.text === "") continue;
    const raw = rawFields(row.source, delimiter);
    if (!raw) continue;
    for (const field of raw) {
      if (!field.startsWith(QUOTE)) return false;
      fields += 1;
    }
  }
  return fields > 0;
}
