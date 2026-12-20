import { readdirSync, readFileSync } from "node:fs";
import { toString } from "mdast-util-to-string";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { describe, expect, it } from "vitest";
import { CHAPTERS, extractHeadings, getChapter, neighbours, slugifyHeading } from "@/lib/docs";

const DIR = new URL("../src/content/docs/", import.meta.url);
const read = (slug: string) => readFileSync(new URL(`${slug}.md`, DIR), "utf8");

/** The h2–h4 headings react-markdown will render, in order (same parser stack). */
function renderedHeadings(md: string): string[] {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(md);
  const out: string[] = [];
  visit(tree, "heading", (node) => {
    if (node.depth >= 2 && node.depth <= 4) out.push(toString(node).trim());
  });
  return out;
}

describe("docs manifest", () => {
  it("has exactly one chapter per markdown file, numbered in order", () => {
    const files = readdirSync(DIR)
      .filter((f) => /^\d{2}-.+\.md$/.test(f))
      .map((f) => f.slice(0, -3))
      .sort();
    expect(CHAPTERS.map((c) => c.slug)).toEqual(files);
    CHAPTERS.forEach((c, i) => {
      expect(c.n).toBe(i + 1);
      expect(c.slug.startsWith(String(c.n).padStart(2, "0") + "-")).toBe(true);
    });
  });

  it("looks up chapters and their neighbours", () => {
    expect(getChapter("07-credit-gate")?.n).toBe(7);
    expect(getChapter("nope")).toBeUndefined();
    expect(neighbours(CHAPTERS[0].slug).prev).toBeUndefined();
    expect(neighbours(CHAPTERS[0].slug).next?.n).toBe(2);
    expect(neighbours(CHAPTERS.at(-1)!.slug).next).toBeUndefined();
    expect(neighbours("nope")).toEqual({});
  });
});

describe("heading ids", () => {
  it("slugifies deterministically", () => {
    expect(slugifyHeading("The `credit-gate` [program](/docs/07-credit-gate)")).toBe("the-credit-gate-program");
    expect(slugifyHeading("Fresh / Warned / Stale")).toBe("fresh-warned-stale");
    expect(slugifyHeading("§ — ")).toBe("section");
  });

  it("skips h1 and fenced code, and de-duplicates ids", () => {
    const md = ["# Title", "## Intro", "```", "## not a heading", "```", "### Intro", "## Intro"].join("\n");
    expect(extractHeadings(md)).toEqual([
      { level: 2, text: "Intro", id: "intro" },
      { level: 3, text: "Intro", id: "intro-2" },
      { level: 2, text: "Intro", id: "intro-3" },
    ]);
  });

  it("keeps underscores inside code spans and words, drops emphasis", () => {
    const [h] = extractHeadings("### 8.3.3 `NAV_effective` and **bold** _em_ snake_case");
    expect(h.text).toBe("8.3.3 NAV_effective and bold em snake_case");
    expect(h.id).toBe("833-naveffective-and-bold-em-snakecase"); // ids unchanged by the fix
  });

  it("tolerates CRLF sources", () => {
    expect(extractHeadings("## One\r\n## Two\r\n").map((h) => h.id)).toEqual(["one", "two"]);
  });

  // Markdown.tsx assigns ids to h2–h4 by position, so the scanner must find
  // exactly the headings the renderer emits, or every ToC link after the first
  // mismatch points at the wrong section.
  it.each(CHAPTERS.map((c) => c.slug))("ToC matches the rendered headings in %s", (slug) => {
    const md = read(slug);
    expect(extractHeadings(md).map((h) => h.text)).toEqual(renderedHeadings(md));
  });
});
