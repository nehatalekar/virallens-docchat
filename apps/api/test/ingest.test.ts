import { describe, expect, it } from "vitest";
import { nameKey } from "../src/documents/files.js";
import { pack } from "../src/ingest/chunk.js";
import { isFaithful } from "../src/ingest/faithful.js";
import { sectionize } from "../src/ingest/text.js";

describe("pack", () => {
  it("never exceeds the limit and keeps every sentence", () => {
    const text = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} is here.`).join(" ");
    const chunks = pack(text, 200);
    expect(chunks.every((c) => c.length <= 200)).toBe(true);
    for (let i = 0; i < 60; i++) expect(chunks.join(" ")).toContain(`Sentence number ${i} is here.`);
  });

  it("repeats the table header in every piece of a split table", () => {
    const rows = Array.from({ length: 40 }, (_, i) => `| Item ${i} | ${i * 10} |`);
    const table = ["| Name | Amount |", "| --- | --- |", ...rows].join("\n");
    const chunks = pack(table, 200);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.startsWith("| Name | Amount |\n| --- | --- |")).toBe(true);
    expect(chunks.join("\n")).toContain("| Item 39 | 390 |");
  });

  it("carries a short sentence across a boundary as overlap", () => {
    const text = `${"A long opening sentence that fills space. ".repeat(4)}Short tail. Next part begins here and goes on.`;
    const chunks = pack(text, 180, 40);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[1]).toMatch(/^Short tail\./);
  });
});

describe("sectionize", () => {
  it("keeps line breaks and repeats a table header across sections", () => {
    const rows = Array.from({ length: 400 }, (_, i) => `| r${i} | ${i} |`);
    const text = ["# Title", "", "Intro line.", "", "| Key | Value |", "| --- | --- |", ...rows].join("\n");
    const sections = sectionize(text);
    expect(sections.length).toBeGreaterThan(1);
    expect(sections[0]!.text.startsWith("# Title\n\nIntro line.")).toBe(true);
    expect(sections[1]!.text.startsWith("| Key | Value |\n| --- | --- |")).toBe(true);
    expect(sections.map((s) => s.number)).toEqual(sections.map((_, i) => i + 1));
  });
});

describe("isFaithful", () => {
  const source = "Revenue 1,200 950\nCosts 400 380\nRegion North";

  it("accepts a rearrangement of the same values", () => {
    expect(isFaithful(source, "| Region | North |\n| --- | --- |\n| Revenue | 1200 | 950 |\n| Costs | 400 | 380 |")).toBe(
      true,
    );
  });

  it("rejects an invented number", () => {
    expect(isFaithful(source, "| Revenue | 1,200 | 950 |\n| Costs | 400 | 380 |\n| Total | 1,600 | 1,330 |")).toBe(false);
  });

  it("rejects a dropped number", () => {
    expect(isFaithful(source, "| Revenue | 1,200 |\n| Costs | 400 | 380 |\nRegion North")).toBe(false);
  });
});

describe("nameKey", () => {
  it("groups the same document across case, spacing and format", () => {
    expect(nameKey("Lease Agreement.pdf")).toBe(nameKey("lease  agreement.DOCX"));
    expect(nameKey("Lease Agreement.pdf")).not.toBe(nameKey("Lease Agreement v2.pdf"));
  });
});
