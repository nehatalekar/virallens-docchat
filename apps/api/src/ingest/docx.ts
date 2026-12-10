import mammoth from "mammoth";
import { sectionize } from "./text.js";
import { type ExtractedPage, UnreadableFileError } from "./types.js";

/**
 * Word -> HTML (mammoth) -> Markdown-ish text. Going through HTML keeps table
 * structure, which mammoth's plain-text output throws away.
 */
export async function extractDocx(data: Buffer): Promise<ExtractedPage[]> {
  let html: string;
  try {
    ({ value: html } = await mammoth.convertToHtml({ buffer: data }));
  } catch {
    throw new UnreadableFileError("This Word file couldn't be opened. It may be damaged or not a .docx");
  }
  const pages = sectionize(htmlToText(html));
  if (pages.length === 0) throw new UnreadableFileError("That file has no text in it");
  return pages;
}

// Entities stay encoded until the very end, so a literal "<" in the text
// (encoded as &lt;) can never be mistaken for a tag and stripped.
const stripTags = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

export function htmlToText(html: string): string {
  const text = html
    .replace(/<table[^>]*>([\s\S]*?)<\/table>/g, (_, body: string) => `\n${tableToMarkdown(body)}\n`)
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/g, (_, n: string, t: string) => `\n${"#".repeat(Number(n))} ${stripTags(t)}\n`)
    .replace(/<li[^>]*>/g, "\n- ")
    .replace(/<br\s*\/?>/g, "\n")
    .replace(/<\/(p|li|ul|ol)>/g, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(text).replace(/\n{3,}/g, "\n\n").trim();
}

function tableToMarkdown(body: string): string {
  const rows = [...body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((r) =>
    [...r[1]!.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => stripTags(c[1]!).replace(/\|/g, "\\|")),
  );
  if (rows.length === 0) return "";
  const width = Math.max(...rows.map((r) => r.length));
  const fmt = (cells: string[]) => `| ${Array.from({ length: width }, (_, k) => cells[k] ?? "").join(" | ")} |`;
  return [fmt(rows[0]!), `|${" --- |".repeat(width)}`, ...rows.slice(1).map(fmt)].join("\n");
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}
