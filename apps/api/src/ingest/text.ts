import { cleanText, type ExtractedPage, UnreadableFileError } from "./types.js";

/** Formats without pages are cut into sections of roughly one printed page. */
const SECTION_CHARS = 3000;

const isTableLine = (line: string) => line.trimStart().startsWith("|");

/**
 * Splits on line boundaries, preferring blank lines, and keeps line breaks so
 * the section reads like the original when shown as a cited source. A table
 * that spans two sections gets its header repeated at the top of the second.
 */
export function sectionize(raw: string): ExtractedPage[] {
  const sections: string[] = [];
  let current: string[] = [];
  let size = 0;
  let tableHeader: string[] = [];

  const flush = () => {
    const text = current.join("\n").trim();
    if (text) sections.push(text);
    current = [];
    size = 0;
  };

  const lines = cleanText(raw).split("\n");
  lines.forEach((line, i) => {
    const inTable = isTableLine(line);
    if (inTable && !isTableLine(lines[i - 1] ?? "")) tableHeader = lines.slice(i, i + 2);
    if (!inTable) tableHeader = [];

    const full = size + line.length > SECTION_CHARS;
    const softBreak = size > SECTION_CHARS * 0.8 && line.trim() === "";
    if (current.length > 0 && (full || softBreak)) {
      flush();
      if (inTable && !tableHeader.includes(line)) {
        current.push(...tableHeader);
        size = tableHeader.join("\n").length;
      }
    }
    current.push(line);
    size += line.length + 1;
  });
  flush();

  return sections.map((text, i) => ({ number: i + 1, text }));
}

export function extractText(data: Buffer): ExtractedPage[] {
  const text = data.toString("utf8").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const pages = sectionize(text);
  if (pages.length === 0) throw new UnreadableFileError("That file has no text in it");
  return pages;
}
