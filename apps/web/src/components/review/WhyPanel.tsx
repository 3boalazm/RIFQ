"use client";

import { useId, useState } from "react";
import { formatNumber } from "@masaha/i18n";
import type { MatchedRule } from "@masaha/contracts";
import { t } from "@/lib/copy";

/**
 * «لماذا هذه التوصية» (design-guidelines §7): the human-readable condition, the values that made it
 * hold as badges, and the raw expression folded under «تفاصيل للمراجع».
 *
 * AT-01 step 4 asserts exactly these three parts, so they are separately addressable:
 * `why-condition`, `why-inputs`, `why-expression`.
 */
export function WhyPanel({ rule, id }: { rule: MatchedRule; id: string }) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const inputs = Object.entries(rule.reason.inputs ?? {});

  return (
    <div className="mt-3 rounded-md bg-surface2 p-4">
      <h4 className="text-small font-semibold text-ink">{t("result.why")}</h4>
      <p className="mt-2 text-body text-ink2" data-testid={`why-condition-${id}`}>
        <span className="text-ink3">{t("result.condition")} </span>
        {rule.reason.condition}
      </p>

      {inputs.length > 0 ? (
        <>
          <p className="mt-3 text-caption text-ink3">{t("result.why.inputsNote")}</p>
          <ul className="mt-2 flex flex-wrap gap-2" data-testid={`why-inputs-${id}`}>
            {inputs.map(([key, value]) => (
              <li
                key={key}
                className="rounded-pill bg-primarySoft px-3 py-1 text-caption text-primary"
                dir="ltr"
              >
                <span className="font-medium">{key}</span> = {formatValue(value)}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="mt-2 text-caption text-ink3">{t("result.why.none")}</p>
      )}

      <button
        type="button"
        className="mt-3 text-caption font-medium text-primary underline-offset-4 hover:underline"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setOpen((current) => !current)}
      >
        {t("result.detailsForReviewer")}
      </button>
      <div id={detailsId} hidden={!open} className="mt-2">
        <p className="text-caption text-ink3">{t("result.expression")}</p>
        <code
          dir="ltr"
          className="mt-1 block overflow-x-auto rounded-sm bg-surface p-2 text-caption text-ink"
          data-testid={`why-expression-${id}`}
        >
          {rule.reason.logic}
        </code>
      </div>
    </div>
  );
}

function formatValue(value: unknown): string {
  if (typeof value === "number") return formatNumber(value, "ar");
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}
