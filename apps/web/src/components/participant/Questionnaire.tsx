"use client";

import { useLayoutEffect, useRef } from "react";
import { formatNumber } from "@masaha/i18n";
import type { AnswerValue, AttemptItem, AnsweredItem } from "@masaha/contracts";
import { t } from "@/lib/copy";
import { ExperimentalBadge } from "@/components/ui/Fields";

/**
 * The questionnaire, rendered entirely from `listAttemptItems` (addendum 4).
 *
 * Nothing here types clinical text: the question stem, the option labels, the scale bounds and its
 * end labels all come from the API, already resolved to the attempt's `sex` by the server. The UI
 * contributes only chrome — the step counter, «اختياري», and the inline validation sentence.
 */
export interface QuestionnaireStep {
  section: string;
  items: AttemptItem[];
}

/**
 * The steps are the pinned version's own sections, in the order the API returns them. No splitting
 * or merging: the grouping is data, so a version that adds a section gets a step for free.
 */
export function stepsOf(items: AttemptItem[]): QuestionnaireStep[] {
  const steps: QuestionnaireStep[] = [];
  for (const item of items) {
    const last = steps[steps.length - 1];
    if (last && last.section === item.section) last.items.push(item);
    else steps.push({ section: item.section, items: [item] });
  }
  return steps;
}

export type AnswerMap = Record<string, AnswerValue>;

export function answersFrom(saved: AnsweredItem[]): AnswerMap {
  const map: AnswerMap = {};
  for (const answer of saved) map[answer.itemKey] = answer.value;
  return map;
}

/** The answers of the given items, as the save request takes them. */
export function answersOf(items: AttemptItem[], answers: AnswerMap): AnsweredItem[] {
  const rows: AnsweredItem[] = [];
  for (const item of items) {
    const value = answers[item.itemKey];
    if (value !== undefined) rows.push({ itemKey: item.itemKey, value });
  }
  return rows;
}

/** A question with no text is a version defect: say so, never render a blank control. */
export function hasText(item: AttemptItem): boolean {
  return typeof item.text === "string" && item.text.trim().length > 0;
}

export function QuestionField({
  item,
  value,
  invalid,
  onChange,
}: {
  item: AttemptItem;
  value: AnswerValue | undefined;
  invalid: boolean;
  onChange: (value: AnswerValue) => void;
}) {
  const id = `item-${item.itemKey}`;
  const describedBy = invalid ? `${id}-error` : item.required ? undefined : `${id}-hint`;

  return (
    <fieldset
      className={`flex flex-col gap-4 rounded-xl border bg-surface p-5 shadow-1 sm:p-6 ${
        invalid ? "border-danger" : "border-line [[data-theme=light]_&]:border-transparent"
      }`}
      data-testid={`item-${item.itemKey}`}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
    >
      <legend className="float-start w-full font-display text-h3 font-semibold leading-snug text-ink">
        {item.text}
      </legend>
      {item.required ? null : (
        <p id={`${id}-hint`} className="text-caption text-ink3">
          {item.kind === "multi" ? t("participant.answer.multi") : t("participant.answer.optional")}
        </p>
      )}

      {item.kind === "scale" ? (
        <ScaleField item={item} value={value} onChange={onChange} />
      ) : item.kind === "single" ? (
        <ChoiceField item={item} value={value} onChange={onChange} multiple={false} />
      ) : (
        <ChoiceField item={item} value={value} onChange={onChange} multiple />
      )}

      {invalid ? (
        <p id={`${id}-error`} className="text-small text-danger" role="alert">
          {t("participant.answer.required")}
        </p>
      ) : null}
    </fieldset>
  );
}

// Scale points are round targets of at least 44px (WCAG 2.5.5); the chosen one is filled, not
// just tinted, so the answer reads at a glance. Focus shows on the round target itself.
const CHIP =
  "inline-flex h-11 min-w-11 cursor-pointer items-center justify-center rounded-pill border text-body font-semibold transition-colors duration-150 ease-quiet has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus sm:h-12 sm:min-w-12";

function ScaleField({
  item,
  value,
  onChange,
}: {
  item: AttemptItem;
  value: AnswerValue | undefined;
  onChange: (value: AnswerValue) => void;
}) {
  const scale = item.kind === "scale" ? item.scale : undefined;
  if (!scale) return null;
  const values: number[] = [];
  for (let n = scale.min; n <= scale.max; n += 1) values.push(n);
  const selected = typeof value === "number" ? value : undefined;

  return (
    <div className="flex w-fit max-w-full flex-col gap-2">
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={item.text}>
        {values.map((n) => (
          <label
            key={n}
            className={`${CHIP} ${
              selected === n
                ? "border-primary bg-primary text-onPrimary shadow-1"
                : "border-line bg-surface2 text-ink2 hover:border-primary"
            }`}
          >
            <input
              type="radio"
              className="sr-only"
              name={`${item.itemKey}-scale`}
              value={n}
              checked={selected === n}
              onChange={() => onChange(n)}
            />
            <span className="numeric">{formatNumber(n, "ar")}</span>
          </label>
        ))}
      </div>
      {scale.minLabel || scale.maxLabel ? (
        <div className="flex justify-between gap-3 text-small text-ink2">
          <span>{scale.minLabel}</span>
          <span>{scale.maxLabel}</span>
        </div>
      ) : (
        <p className="text-caption text-ink3">
          {t("participant.answer.scale", {
            min: formatNumber(scale.min, "ar"),
            max: formatNumber(scale.max, "ar"),
          })}
        </p>
      )}
    </div>
  );
}

function ChoiceField({
  item,
  value,
  onChange,
  multiple,
}: {
  item: AttemptItem;
  value: AnswerValue | undefined;
  onChange: (value: AnswerValue) => void;
  multiple: boolean;
}) {
  const options = item.kind === "scale" ? undefined : item.options;
  const chosen = multiple
    ? new Set(Array.isArray(value) ? value : [])
    : new Set(typeof value === "string" ? [value] : []);

  return (
    <div
      className="flex flex-col gap-2"
      role={multiple ? "group" : "radiogroup"}
      aria-label={item.text}
    >
      {(options ?? []).map((option) => {
        const checked = chosen.has(option.value);
        return (
          <label
            key={option.value}
            className={`flex min-h-[56px] cursor-pointer items-center gap-3 rounded-lg border-2 px-4 py-3 text-body transition-colors duration-150 ease-quiet ${
              checked
                ? "border-primary bg-primarySoft font-medium text-ink"
                : "border-transparent bg-surface2 text-ink2 hover:border-line"
            }`}
          >
            <input
              type={multiple ? "checkbox" : "radio"}
              className="size-5 shrink-0 accent-[var(--color-primary)]"
              name={`${item.itemKey}-option`}
              value={option.value}
              checked={checked}
              onChange={() => {
                if (!multiple) {
                  onChange(option.value);
                  return;
                }
                const next = new Set(chosen);
                if (next.has(option.value)) next.delete(option.value);
                else next.add(option.value);
                onChange([...next]);
              }}
            />
            <span>{option.label}</span>
          </label>
        );
      })}
    </div>
  );
}

/** The step header: «الخطوة n من m» with a thin progress bar (design-guidelines §7). */
export function StepProgress({
  current,
  total,
  answered,
  items,
}: {
  current: number;
  total: number;
  answered: number;
  items: number;
}) {
  const percent = items === 0 ? 0 : Math.round((answered / items) * 100);
  return (
    <div
      className="glass sticky top-12 z-10 flex flex-col gap-3 rounded-xl p-4 shadow-1"
      data-testid="participant-progress"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-display text-h3 font-bold text-ink">
          {t("participant.attempt.title")}
        </h1>
        <ExperimentalBadge label={t("common.experimental")} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-small font-medium text-ink" aria-live="polite">
          {t("participant.step", {
            current: formatNumber(current, "ar"),
            total: formatNumber(total, "ar"),
          })}
        </p>
      </div>
      {/* One dot per step: done, current (wide) and ahead. Decorative; the sentence above says it. */}
      <ol aria-hidden="true" className="flex items-center gap-1.5">
        {Array.from({ length: total }, (_, index) => (
          <li
            key={index}
            className={`h-2 rounded-pill transition-all duration-300 ${
              index + 1 === current
                ? "w-6 bg-primary"
                : index + 1 < current
                  ? "w-2 bg-primary opacity-60"
                  : "w-2 bg-line"
            }`}
          />
        ))}
      </ol>
      <div
        role="progressbar"
        aria-label={t("participant.step.progress")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-1.5 w-full overflow-hidden rounded-pill bg-surface2"
      >
        <ProgressFill percent={percent} />
      </div>
    </div>
  );
}

/**
 * The bar's width is set through the DOM (CSSOM), not a style attribute: the CSP forbids inline
 * style attributes (`style-src-attr 'none'`, ARENA-012b), and server-rendered markup would carry one.
 */
function ProgressFill({ percent }: { percent: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) ref.current.style.width = `${percent}%`;
  }, [percent]);
  return (
    <div ref={ref} className="h-full w-0 rounded-pill bg-primary transition-[width] duration-500" />
  );
}
