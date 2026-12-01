import { Text, View } from "react-native";
import type { AnswerValue, AttemptItem } from "@masaha/contracts";
import { t } from "@/lib/copy";
import { useColors, type } from "@/lib/theme";
import { Caption, Card, Choice, NumberScale, styles } from "@/components/kit";

/**
 * One question, rendered entirely from `listAttemptItems`: the stem, the option labels, the scale
 * bounds and its end labels all come from the API, already resolved to the attempt's `sex` by the
 * server. The app contributes only chrome — «اختياري» and the validation sentence.
 *
 * An unanswered required question is marked in the attention colour, not red: red is kept for an
 * urgent referral.
 */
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
  const colors = useColors();
  return (
    <Card>
      <View
        testID={`item-${item.itemKey}`}
        style={[
          { gap: 12 },
          invalid && { borderStartWidth: 3, borderStartColor: colors.warning, paddingStart: 12 },
        ]}
      >
        <Text accessibilityRole="header" style={[type.h3, styles.rtl, { color: colors.ink }]}>
          {item.text}
        </Text>
        {item.required ? null : (
          <Caption>
            {item.kind === "multi"
              ? t("participant.answer.multi")
              : t("participant.answer.optional")}
          </Caption>
        )}

        {item.kind === "scale" ? (
          <ScaleAnswer item={item} value={value} onChange={onChange} />
        ) : (
          <ChoiceAnswer item={item} value={value} onChange={onChange} />
        )}

        {invalid ? (
          <Text
            accessibilityRole="alert"
            testID={`item-error-${item.itemKey}`}
            style={[type.small, styles.rtl, { color: colors.warning }]}
          >
            {t("participant.answer.required")}
          </Text>
        ) : null}
      </View>
    </Card>
  );
}

function ScaleAnswer({
  item,
  value,
  onChange,
}: {
  item: Extract<AttemptItem, { kind: "scale" }>;
  value: AnswerValue | undefined;
  onChange: (value: AnswerValue) => void;
}) {
  const colors = useColors();
  const { scale } = item;
  return (
    <View style={{ gap: 8 }}>
      <NumberScale
        label={item.text}
        min={scale.min}
        max={scale.max}
        value={typeof value === "number" ? value : null}
        onChange={onChange}
        testID={`answer-${item.itemKey}`}
      />
      {scale.minLabel || scale.maxLabel ? (
        <View style={[styles.row, { justifyContent: "space-between" }]}>
          <Text style={[type.small, styles.rtl, { color: colors.ink2, flexShrink: 1 }]}>
            {scale.minLabel}
          </Text>
          <Text style={[type.small, styles.rtl, { color: colors.ink2, flexShrink: 1 }]}>
            {scale.maxLabel}
          </Text>
        </View>
      ) : (
        <Caption>
          {t("participant.answer.scale", { min: String(scale.min), max: String(scale.max) })}
        </Caption>
      )}
    </View>
  );
}

function ChoiceAnswer({
  item,
  value,
  onChange,
}: {
  item: Extract<AttemptItem, { kind: "single" | "multi" }>;
  value: AnswerValue | undefined;
  onChange: (value: AnswerValue) => void;
}) {
  const multiple = item.kind === "multi";
  const chosen = multiple
    ? new Set(Array.isArray(value) ? value : [])
    : new Set(typeof value === "string" ? [value] : []);
  return (
    <View
      accessibilityRole={multiple ? undefined : "radiogroup"}
      accessibilityLabel={item.text}
      style={{ gap: 8 }}
    >
      {item.options.map((option) => (
        <Choice
          key={option.value}
          label={option.label}
          role={multiple ? "checkbox" : "radio"}
          selected={chosen.has(option.value)}
          testID={`answer-${item.itemKey}-${option.value}`}
          onPress={() => {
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
      ))}
    </View>
  );
}
