import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { arabicDigits, shapeArabic, visualLine } from "../../src/report/pdf/arabic";
import { reportFonts } from "../../src/report/pdf/font";
import { PdfDocument } from "../../src/report/pdf/pdf-writer";
import { mean1, topTriggers, trackingSummary } from "../../src/report/report-rules";
import { renderReportPdf } from "../../src/report/report-pdf";

/** ARENA-011: the in-house shaping, ordering and PDF output of the therapist report. */
describe("Arabic shaping and right-to-left order", () => {
  it("picks isolated, initial, medial and final forms from the neighbours", () => {
    // بيت: beh initial, yeh medial, teh final
    expect([...shapeArabic("بيت")].map((c) => c.codePointAt(0)!.toString(16))).toEqual([
      "fe91",
      "fef4",
      "fe96",
    ]);
    // دار: dal isolated (never joins forward), alef final? no — dal does not join the alef, so isolated, alef isolated, reh isolated
    expect([...shapeArabic("دار")].map((c) => c.codePointAt(0)!.toString(16))).toEqual([
      "fea9",
      "fe8d",
      "fead",
    ]);
  });

  it("makes the lam-alef ligature, isolated or final", () => {
    expect([...shapeArabic("لا")].map((c) => c.codePointAt(0)!.toString(16))).toEqual(["fefb"]);
    expect([...shapeArabic("سلام")].map((c) => c.codePointAt(0)!.toString(16))).toEqual([
      "feb3",
      "fefc",
      "fee1",
    ]);
  });

  it("keeps diacritics verbatim, after their letter, without breaking the joining", () => {
    const shaped = [...shapeArabic("بَيت")].map((c) => c.codePointAt(0)!.toString(16));
    expect(shaped).toEqual(["fe91", "64e", "fef4", "fe96"]);
    // Reversed for drawing cluster by cluster: the mark still follows its own letter.
    expect([...visualLine("بَيت")].map((c) => c.codePointAt(0)!.toString(16))).toEqual([
      "fe96",
      "fef4",
      "fe91",
      "64e",
    ]);
    expect(shapeArabic("الانشِغالُ").normalize("NFKC")).toBe("الانشِغالُ".normalize("NFKC"));
  });

  it("moves a mark back over its letter and returns the pen (no GPOS in this writer)", () => {
    const doc = new PdfDocument(reportFonts());
    const page = doc.addPage();
    doc.textRight(page, "بَ", 500, 700, 12);
    const raw = doc.render().toString("latin1");
    const streams = [...raw.matchAll(/\/FlateDecode[^]*?\nstream\n([^]*?)\nendstream/g)].map((m) =>
      inflateSync(Buffer.from(m[1]!, "latin1")).toString("latin1"),
    );
    const run = streams.map((s) => s.match(/\[([^\]]*)\] TJ/)).find(Boolean);
    expect(run).toBeTruthy();
    // <letter> +shift <mark> -back : the mark is drawn shifted left, then the pen is restored.
    const parts = run![1]!.trim().split(/\s+/);
    expect(parts).toHaveLength(4);
    const [shift, back] = [Number(parts[1]), Number(parts[3])];
    expect(shift).toBeGreaterThan(0);
    expect(back).toBeLessThan(0);
  });

  it("keeps digits left-to-right inside a reversed line and mirrors brackets", () => {
    const line = visualLine("عدد ١٢ (تجريبي)");
    expect(line.startsWith("(")).toBe(true); // the closing bracket, mirrored, now opens the visual line
    expect(line).toContain("١٢");
    expect(arabicDigits("2026-11-28")).toBe("٢٠٢٦-١١-٢٨");
  });
});

describe("report rules", () => {
  it("rounds means to one decimal and is null without values", () => {
    expect(mean1([])).toBeNull();
    expect(mean1([3, 4, 4])).toBe(3.7);
  });

  it("ranks triggers by mentions then key, with the newest source (ties: greater versionId)", () => {
    const at = new Date("2026-11-27T10:00:00Z");
    const rows = [
      {
        occurredAt: at,
        localDate: "2026-11-27",
        craving: 1,
        mood: 1,
        triggerKeys: ["b", "a"],
        versionId: "v1",
      },
      {
        occurredAt: at,
        localDate: "2026-11-27",
        craving: 1,
        mood: 1,
        triggerKeys: ["a"],
        versionId: "v2",
      },
    ];
    const top = topTriggers(rows, [
      { occurredAt: at, localDate: "2026-11-27", triggerKey: "c", versionId: "v1" },
    ]);
    expect(top.map((t) => [t.key, t.mentions])).toEqual([
      ["a", 2],
      ["b", 1],
      ["c", 1],
    ]);
    expect(top[0]!.source.versionId).toBe("v2");
    expect(topTriggers([...rows].reverse(), [])[0]!.source.versionId).toBe("v2");
    expect(trackingSummary(rows, [])).toMatchObject({ checkIns: 2, lapses: 0, lapseDays: 0 });
  });
});

/** Text actually drawn in a PDF this writer made: content streams decoded through each ToUnicode. */
function drawnText(pdf: Buffer): string {
  const raw = pdf.toString("latin1");
  const objects = new Map<number, { dict: string; stream: Buffer | null }>();
  for (const match of raw.matchAll(/(\d+) 0 obj\n([\s\S]*?)\nendobj/g)) {
    const body = match[2]!;
    const at = body.indexOf("\nstream\n");
    const dict = at >= 0 ? body.slice(0, at) : body;
    let stream: Buffer | null = null;
    if (at >= 0) {
      const data = Buffer.from(body.slice(at + 8, body.lastIndexOf("\nendstream")), "latin1");
      stream = dict.includes("/FlateDecode") ? inflateSync(data) : data;
    }
    objects.set(Number(match[1]), { dict, stream });
  }
  const unicode = new Map<string, Map<string, string>>();
  for (const { dict } of objects.values()) {
    const fonts = dict.match(/\/Font << ([^>]*) >>/);
    if (!fonts) continue;
    for (const ref of fonts[1]!.matchAll(/\/(F\d+) (\d+) 0 R/g)) {
      const type0 = objects.get(Number(ref[2]))!.dict;
      const cmap = objects
        .get(Number(type0.match(/\/ToUnicode (\d+) 0 R/)![1]))!
        .stream!.toString("latin1");
      const map = new Map<string, string>();
      for (const pair of cmap.matchAll(/<([0-9A-F]{4})> <([0-9A-F]+)>/g)) {
        const units = pair[2]!.match(/.{4}/g)!.map((h) => parseInt(h, 16));
        map.set(pair[1]!, String.fromCharCode(...units));
      }
      unicode.set(ref[1]!, map);
    }
  }
  let text = "";
  for (const { dict, stream } of objects.values()) {
    if (!stream || dict.includes("/Length1") || dict === "<<  /Length") continue;
    // Runs are `[<gids> n <gids> ...] TJ` (numbers only reposition marks) or a plain `<gids> Tj`.
    const runs = /\/(F\d+) [\d.]+ Tf [\d.-]+ [\d.-]+ Td (?:\[([^\]]*)\] TJ|<([0-9A-F]*)> Tj)/g;
    for (const run of stream.toString("latin1").matchAll(runs)) {
      const map = unicode.get(run[1]!)!;
      const hex =
        run[2] !== undefined
          ? [...run[2].matchAll(/<([0-9A-F]*)>/g)].map((m) => m[1]).join("")
          : run[3]!;
      for (const gid of hex.match(/.{4}/g) ?? []) text += map.get(gid) ?? "\uFFFD";
    }
  }
  return text;
}

const multiset = (text: string) => {
  const counts = new Map<string, number>();
  for (const ch of text.normalize("NFKC").replace(/\s+/g, ""))
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  return counts;
};

describe("the PDF", () => {
  const entry = (day: number) => ({
    submittedOn: `2026-11-${String(day).padStart(2, "0")}`,
    assessmentVersionId: "assessment-v0",
    stage: 2,
    stageLabel: "استخدام خطِر",
    scores: { salience: day, mood: 2, conflict: 1, tolerance: 3, relapse: 2, withdrawal: 1 },
    labels: {
      salience:
        "الانشغال الذهني الطويل جداً جداً جداً جداً جداً جداً جداً جداً جداً جداً جداً جداً جداً جداً",
      mood: "تعديل المزاج والهروب",
      conflict: "الصراع مع الحياة اليومية",
      tolerance: "التحمّل والتصعيد",
      relapse: "فقدان السيطرة والانتكاس",
      withdrawal: "أعراض الانقطاع",
    },
  });
  const report = (entries: number) => ({
    generatedAt: "2026-11-28T09:00:00.000Z",
    timeZone: "Asia/Riyadh",
    today: "2026-11-28",
    windowDays: 28,
    experimental: true,
    profile: entries
      ? {
          submittedOn: "2026-11-12",
          assessmentVersionId: "assessment-v0",
          pathwayState: "SELF_GUIDED",
          stage: 2,
          stageLabel: "استخدام خطِر",
        }
      : null,
    dimensions: entries ? [{ key: "salience", label: "الانشغال الذهني" }] : [],
    scoreHistory: Array.from({ length: entries }, (_, i) => entry(i + 1)),
    tracking: {
      checkIns: 3,
      meanCraving: 4.5,
      meanMood: 3,
      lapses: 1,
      lapseDays: 1,
      currentStreakDays: 2,
      longestStreakDays: 5,
      totalCleanDays: 20,
    },
    adherence: { completedSessions: 2, activeDays: 2 },
    topTriggers: [{ key: "stress", title: "ضغط", mentions: 3 }],
  });
  const pages = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type \/Page /g) ?? []).length;

  it("is one valid page for a short report", () => {
    const pdf = renderReportPdf(report(0) as never);
    expect(pdf.subarray(0, 8).toString("latin1")).toBe("%PDF-1.7");
    expect(pdf.toString("latin1").trimEnd().endsWith("%%EOF")).toBe(true);
    expect(pages(pdf)).toBe(1);
  });

  it("draws pinned labels verbatim: marks, mixed Arabic and digits, a long wrapped label", () => {
    const vocalized = "الانشِغالُ الذّهنيّ";
    const mixed = "المرحلة 2 من 3 (تجريبي)";
    const long = "عنوان طويل جداً ".repeat(12).trim();
    const sample = report(1) as unknown as {
      scoreHistory: { stageLabel: string; labels: Record<string, string> }[];
      dimensions: { key: string; label: string }[];
    };
    sample.scoreHistory[0]!.stageLabel = mixed;
    sample.scoreHistory[0]!.labels.salience = long;
    sample.scoreHistory[0]!.labels.mood = vocalized;
    sample.dimensions = [{ key: "mood", label: vocalized }];
    const drawn = multiset(drawnText(renderReportPdf(sample as never)));
    for (const label of [vocalized, mixed, long]) {
      for (const [ch, count] of multiset(label))
        expect(drawn.get(ch) ?? 0, `${label} → ${ch}`).toBeGreaterThanOrEqual(count);
    }
    expect([...drawn.keys()]).not.toContain("\uFFFD");
  });

  it("read back by an independent reader (poppler): distinct missing characters, an unbreakable word inside the page", () => {
    // Two characters neither subset has, each its own code; and one 'word' far wider than a line.
    const missing = "رمز ☃ ورمز ♞";
    const unbreakable = "ت".repeat(220);
    const sample = report(1) as unknown as {
      scoreHistory: { stageLabel: string; labels: Record<string, string> }[];
    };
    sample.scoreHistory[0]!.labels.salience = missing;
    sample.scoreHistory[0]!.labels.mood = unbreakable;
    const pdf = renderReportPdf(sample as never);

    // Our own ToUnicode read-back first: each missing character extracts as itself.
    const ours = multiset(drawnText(pdf));
    expect(ours.get("☃")).toBe(1);
    expect(ours.get("♞")).toBe(1);

    const reader = (() => {
      try {
        execFileSync("pdftotext", ["-v"], { stdio: "ignore" });
        return true;
      } catch {
        return false;
      }
    })();
    if (!reader) {
      // CI installs poppler-utils for this test; a sandbox without it still ran the check above.
      expect(process.env.CI, "pdftotext (poppler-utils) is required in CI").toBeFalsy();
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), "report-pdf-"));
    const file = join(dir, "report.pdf");
    writeFileSync(file, pdf);
    const text = execFileSync("pdftotext", ["-enc", "UTF-8", file, "-"]).toString("utf8");
    const extracted = multiset(text);
    expect(extracted.get("☃"), text).toBe(1);
    expect(extracted.get("♞"), text).toBe(1);
    expect(extracted.get("ت") ?? 0).toBeGreaterThanOrEqual(220);
    expect([...extracted.keys()]).not.toContain("\uFFFD");

    // Every word box poppler finds lies inside the A4 page (595.28 × 841.89 pt).
    const boxes = execFileSync("pdftotext", ["-bbox", file, "-"]).toString("utf8");
    const words = [
      ...boxes.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">/g),
    ];
    expect(words.length).toBeGreaterThan(10);
    for (const [, x0, y0, x1, y1] of words) {
      expect(Number(x0)).toBeGreaterThanOrEqual(0);
      expect(Number(y0)).toBeGreaterThanOrEqual(0);
      expect(Number(x1)).toBeLessThanOrEqual(595.28);
      expect(Number(y1)).toBeLessThanOrEqual(841.89);
    }
  });

  it("paginates twelve entries with long labels instead of cutting them", () => {
    expect(pages(renderReportPdf(report(12) as never))).toBeGreaterThanOrEqual(2);
  });
});
