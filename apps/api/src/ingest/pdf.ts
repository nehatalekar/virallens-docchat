import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { TextItem } from "pdfjs-dist/types/src/display/api.js";
import { cleanText, type ExtractedPage, UnreadableFileError } from "./types.js";

const MAX_PAGES = 2000;

interface Run {
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
}

type Line = { y: number; cells: string[]; xs: number[] };

/**
 * Extracts text per page, rebuilding rows and columns from glyph positions.
 * pdfjs gives positioned runs of text, not lines, so naive concatenation
 * turns a table into one long jumble of numbers. Here runs on the same
 * baseline become a line, and a wide horizontal gap starts a new cell.
 */
export async function extractPdf(data: Buffer): Promise<ExtractedPage[]> {
  let doc;
  try {
    doc = await getDocument({
      data: new Uint8Array(data), // pdfjs takes ownership of the buffer it's given
      isEvalSupported: false,
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: 0,
    }).promise;
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === "PasswordException") throw new UnreadableFileError("Password-protected PDFs aren't supported");
    throw new UnreadableFileError("This PDF couldn't be opened. It may be damaged");
  }

  try {
    if (doc.numPages > MAX_PAGES) {
      throw new UnreadableFileError(`PDFs over ${MAX_PAGES} pages aren't supported`);
    }
    const pages: ExtractedPage[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const runs = content.items
        .filter((it): it is TextItem => "str" in it && it.str.trim() !== "")
        .map((it) => ({
          x: it.transform[4] as number,
          y: it.transform[5] as number,
          width: it.width,
          height: Math.abs(it.height) || Math.abs(it.transform[3] as number) || 10,
          text: cleanText(it.str),
        }));
      pages.push(renderPage(n, groupLines(runs)));
      page.cleanup();
    }

    const totalChars = pages.reduce((sum, p) => sum + p.text.trim().length, 0);
    if (totalChars < 20) {
      throw new UnreadableFileError("No selectable text found. Scanned PDFs need OCR, which isn't supported yet");
    }
    return pages;
  } finally {
    await doc.destroy();
  }
}

function groupLines(runs: Run[]): Line[] {
  // PDF y grows upwards: read top to bottom, then left to right.
  const sorted = [...runs].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Run[][] = [];
  for (const run of sorted) {
    const current = lines.at(-1);
    const ref = current?.[0];
    if (current && ref && Math.abs(ref.y - run.y) <= Math.max(2, ref.height * 0.4)) current.push(run);
    else lines.push([run]);
  }

  return lines.map((line) => {
    line.sort((a, b) => a.x - b.x);
    const cells: string[] = [];
    const xs: number[] = [];
    let prevEnd = -Infinity;
    for (const run of line) {
      const gap = run.x - prevEnd;
      if (gap > Math.max(run.height * 1.2, 8) || cells.length === 0) {
        cells.push(run.text.trim());
        xs.push(run.x);
      } else {
        const last = cells.length - 1;
        const joiner = gap > run.height * 0.15 && !cells[last]!.endsWith(" ") ? " " : "";
        cells[last] = (cells[last]! + joiner + run.text).trim();
      }
      prevEnd = run.x + run.width;
    }
    return { y: line[0]!.y, cells, xs };
  });
}

/** Three or more consecutive multi-cell lines are treated as a table. */
const MIN_TABLE_ROWS = 3;

function renderPage(number: number, lines: Line[]): ExtractedPage {
  const out: string[] = [];
  const messySource: string[] = [];
  let i = 0;
  while (i < lines.length) {
    let j = i;
    while (j < lines.length) {
      if (lines[j]!.cells.length >= 2) j++;
      // A one-cell line between two table rows is a cell that wrapped onto a
      // second line ("Customer portal" / "redesign"), not the end of the table.
      else if (j > i && (lines[j + 1]?.cells.length ?? 0) >= 2) j++;
      else break;
    }

    if (j - i >= MIN_TABLE_ROWS) {
      const block = lines.slice(i, j);
      out.push(toMarkdownTable(block));
      // Rows with differing cell counts usually mean merged or wrapped cells:
      // the grid above is probably wrong, so keep the raw layout for a second pass.
      if (new Set(block.map((l) => l.cells.length)).size > 1) {
        messySource.push(...block.map((l) => l.cells.map((c, k) => `[x=${Math.round(l.xs[k]!)}] ${c}`).join("  ")));
      }
      i = j;
    } else {
      out.push(lines[i]!.cells.join(" "));
      i++;
    }
  }
  return {
    number,
    text: out.join("\n"),
    messyTableSource: messySource.length > 0 ? messySource.join("\n") : undefined,
  };
}

function toMarkdownTable(rows: Line[]): string {
  const width = Math.max(...rows.map((r) => r.cells.length));
  const fmt = (cells: string[]) =>
    `| ${Array.from({ length: width }, (_, k) => (cells[k] ?? "").replace(/\|/g, "\\|")).join(" | ")} |`;
  return [fmt(rows[0]!.cells), `|${" --- |".repeat(width)}`, ...rows.slice(1).map((r) => fmt(r.cells)), ""].join(
    "\n",
  );
}
