import type { TherapistReport } from "@masaha/contracts";
import { reportFonts } from "./pdf/font";
import { PAGE_HEIGHT, PAGE_WIDTH, PdfDocument } from "./pdf/pdf-writer";

/**
 * The report as an A4 PDF (contract 0.14.0-draft): page 1 starts with the profile and the 28-day
 * summary; score history follows and runs onto further pages, with page numbers in the footer.
 * Nothing is cut or shrunk below body size. Copy is neutral and carries no topic word (draft,
 * like the web's i18n copy); clinical labels come from the report itself, verbatim.
 */
const COPY = {
  title: "ملخص للمختص",
  experimental: "تجريبي — المحتوى غير معتمد سريرياً بعد",
  generated: "أُنشئ في",
  profile: "آخر تقييم",
  noAttempt: "لا يوجد تقييم مُرسل بعد.",
  submittedOn: "تاريخ التقييم",
  stage: "المرحلة",
  referral: "المسار الحالي: إحالة إلى مختص (المرحلة لا تُعرض)",
  window: "آخر {n} يوماً",
  noTracking: "لم تبدأ المتابعة اليومية بعد.",
  checkIns: "عدد التسجيلات اليومية",
  meanCraving: "متوسط شدة الرغبة (من 10)",
  meanMood: "متوسط المزاج (من 5)",
  lapses: "عدد الزلّات",
  lapseDays: "أيام فيها زلّة",
  currentStreak: "السلسلة الحالية (أيام)",
  longestStreak: "أطول سلسلة (أيام)",
  cleanDays: "مجموع الأيام النظيفة",
  completedSessions: "تمارين مكتملة",
  activeDays: "أيام فيها تمرين",
  triggers: "أكثر المحفزات تكراراً",
  noTriggers: "لا توجد محفزات مسجّلة في هذه الفترة.",
  mentions: "مرات",
  history: "الدرجات عبر التقييمات",
  page: "صفحة {n} من {m}",
  none: "—",
};

/** Latin digits, as everywhere in the product (design-guidelines §3, `formatNumber`). */
const digits = (value: string | number) => String(value);

const MARGIN = 48;
const RIGHT = PAGE_WIDTH - MARGIN;
const WIDTH = PAGE_WIDTH - 2 * MARGIN;
const BODY = 11;
const LINE = 17;
const FOOTER = 30;

type Line =
  | { kind: "text"; text: string; size: number; bold: boolean; gray: number; gap: number }
  | { kind: "rule"; gap: number };

export function renderReportPdf(report: TherapistReport): Buffer {
  const doc = new PdfDocument(reportFonts());
  const lines: Line[] = [];
  const text = (value: string, size = BODY, bold = false, gray = 0, gap = 0) => {
    for (const piece of doc.wrap(value, size, WIDTH, bold ? "bold" : "regular")) {
      lines.push({ kind: "text", text: piece, size, bold, gray, gap });
      gap = 0;
    }
  };
  const heading = (value: string) => {
    lines.push({ kind: "rule", gap: 10 });
    text(value, 13, true, 0, 6);
  };
  const pair = (label: string, value: string | number | null) =>
    text(`${label}: ${value === null ? COPY.none : digits(value)}`);

  text(COPY.title, 18, true);
  text(COPY.experimental, 10, false, 0.35, 2);
  text(`${COPY.generated} ${digits(report.generatedAt.slice(0, 10))}`, 10, false, 0.35);

  heading(COPY.profile);
  if (!report.profile) text(COPY.noAttempt);
  else {
    pair(COPY.submittedOn, report.profile.submittedOn);
    if (report.profile.pathwayState === "REFERRAL_ACTIVE") text(COPY.referral);
    else text(`${COPY.stage}: ${report.profile.stageLabel ?? COPY.none}`);
    for (const dimension of report.dimensions) {
      const value = report.scoreHistory[report.scoreHistory.length - 1]?.scores[dimension.key];
      pair(dimension.label, value ?? null);
    }
  }

  heading(COPY.window.replace("{n}", digits(report.windowDays || 28)));
  if (!report.today) text(COPY.noTracking);
  else {
    pair(COPY.checkIns, report.tracking.checkIns);
    pair(COPY.meanCraving, report.tracking.meanCraving);
    pair(COPY.meanMood, report.tracking.meanMood);
    pair(COPY.lapses, report.tracking.lapses);
    pair(COPY.lapseDays, report.tracking.lapseDays);
    pair(COPY.currentStreak, report.tracking.currentStreakDays);
    pair(COPY.longestStreak, report.tracking.longestStreakDays);
    pair(COPY.cleanDays, report.tracking.totalCleanDays);
    pair(COPY.completedSessions, report.adherence.completedSessions);
    pair(COPY.activeDays, report.adherence.activeDays);
  }

  heading(COPY.triggers);
  if (report.topTriggers.length === 0) text(COPY.noTriggers);
  for (const trigger of report.topTriggers)
    text(`${trigger.title}: ${digits(trigger.mentions)} ${COPY.mentions}`);

  if (report.scoreHistory.length > 0) {
    heading(COPY.history);
    for (const entry of report.scoreHistory) {
      const stage = entry.stageLabel ? ` — ${entry.stageLabel}` : "";
      text(`${digits(entry.submittedOn)}${stage}`, BODY, true, 0, 6);
      for (const [key, value] of Object.entries(entry.scores))
        pair(entry.labels[key] ?? key, value);
    }
  }

  // Lay the lines out on pages, keeping room for the footer.
  const pages: { line: Line; y: number }[][] = [[]];
  let y = PAGE_HEIGHT - MARGIN;
  for (const line of lines) {
    const height = line.kind === "rule" ? line.gap : line.gap + Math.max(LINE, line.size * 1.5);
    if (y - height < MARGIN + FOOTER) {
      pages.push([]);
      y = PAGE_HEIGHT - MARGIN;
      if (line.kind === "rule") continue; // never start a page with a rule
    }
    y -= height;
    pages[pages.length - 1]!.push({ line, y });
  }

  pages.forEach((placed, index) => {
    const page = doc.addPage();
    for (const { line, y: at } of placed) {
      if (line.kind === "rule") doc.rule(page, at + 2, MARGIN, RIGHT);
      else
        doc.textRight(
          page,
          line.text,
          RIGHT,
          at,
          line.size,
          line.bold ? "bold" : "regular",
          line.gray,
        );
    }
    const footer = COPY.page.replace("{n}", digits(index + 1)).replace("{m}", digits(pages.length));
    doc.textCentre(page, footer, PAGE_WIDTH / 2, MARGIN - 8, 9, "regular", 0.4);
  });
  return doc.render();
}
