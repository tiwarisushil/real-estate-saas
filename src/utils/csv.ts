/**
 * Minimal RFC 4180 CSV writer. A dependency for this would be all cost and no benefit —
 * the whole job is quoting, and getting that wrong is the only way to corrupt an export.
 */

/**
 * Quotes a single field. A leading =, +, - or @ is prefixed with a tab so spreadsheets
 * treat it as text: without it, a lead named "=cmd|..." becomes a formula the moment the
 * file is opened, which is the classic CSV injection.
 */
function escapeField(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `\t${text}`;
  if (/[",\n\r]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

export interface CsvColumn<T> {
  header: string;
  value: (row: T) => unknown;
}

export function toCsv<T>(rows: T[], columns: CsvColumn<T>[]): string {
  const lines = [columns.map((c) => escapeField(c.header)).join(",")];
  for (const row of rows) {
    lines.push(columns.map((c) => escapeField(c.value(row))).join(","));
  }
  // CRLF and a UTF-8 BOM: without the BOM Excel on Windows renders "₹" and Indian names
  // in accented scripts as mojibake.
  return `\ufeff${lines.join("\r\n")}\r\n`;
}

/** Safe, dated filename for a download — no spaces, no separators from user input. */
export function csvFilename(prefix: string): string {
  const stamp = new Date().toISOString().slice(0, 10);
  return `${prefix.replace(/[^a-z0-9-]/gi, "-").toLowerCase()}-${stamp}.csv`;
}

/* --------------------------------------------------------------------- reading */

/**
 * RFC 4180 reader. Written rather than pulled in for the same reason as the writer: the
 * whole job is quoting, and a parser that splits on commas mangles every row containing an
 * address — which, for a real-estate CRM, is most of them.
 *
 * Handles quoted fields, escaped quotes (""), commas and newlines inside quotes, CRLF or
 * LF line endings, and a UTF-8 BOM left by Excel.
 */
export function parseCsv(text: string): string[][] {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;

  const endField = () => {
    row.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    // A trailing newline would otherwise produce a final row of one empty string.
    if (row.length > 1 || row[0] !== "") rows.push(row);
    row = [];
  };

  while (i < input.length) {
    const char = input[i];

    if (quoted) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      field += char;
      i += 1;
      continue;
    }

    if (char === '"' && field === "") {
      quoted = true;
      i += 1;
      continue;
    }
    if (char === ",") {
      endField();
      i += 1;
      continue;
    }
    if (char === "\r") {
      // Swallow CRLF as one break.
      if (input[i + 1] === "\n") i += 1;
      endRow();
      i += 1;
      continue;
    }
    if (char === "\n") {
      endRow();
      i += 1;
      continue;
    }

    field += char;
    i += 1;
  }

  if (field !== "" || row.length > 0) endRow();
  return rows;
}
