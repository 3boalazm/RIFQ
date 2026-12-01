import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { t } from "@/lib/copy";
import type { Breathing } from "@/lib/participant";
import { NUMERAL_FONT, radius, spacing, useColors, type } from "@/lib/theme";
import { Button, Caption, styles } from "@/components/kit";

interface TimerState {
  active: boolean;
  phase: number;
  cycle: number;
  remaining: number;
  complete: boolean;
}

/**
 * The breathing timer. It exists only when the API gives timings: the phases, their titles, their
 * seconds and the number of cycles are all the version's, and the app counts them down as given.
 */
export function BreathingTimer({ breathing }: { breathing: Breathing }) {
  const colors = useColors();
  const initial = (): TimerState => ({
    active: false,
    phase: 0,
    cycle: 1,
    remaining: breathing.phases[0]?.seconds ?? 0,
    complete: false,
  });
  const [state, setState] = useState<TimerState>(initial);

  useEffect(() => {
    if (!state.active) return;
    const id = setInterval(
      () =>
        setState((current) => {
          if (current.remaining > 1) return { ...current, remaining: current.remaining - 1 };
          const nextPhase = current.phase + 1;
          const next = breathing.phases[nextPhase];
          if (next) return { ...current, phase: nextPhase, remaining: next.seconds };
          const first = breathing.phases[0];
          if (current.cycle < breathing.cycles && first)
            return { ...current, phase: 0, cycle: current.cycle + 1, remaining: first.seconds };
          return { ...current, active: false, remaining: 0, complete: true };
        }),
      1000,
    );
    return () => clearInterval(id);
  }, [breathing, state.active]);

  const phase = breathing.phases[state.phase];
  return (
    <View
      testID="breathing-timer"
      style={{
        backgroundColor: colors.surface2,
        borderRadius: radius.lg,
        padding: spacing[4],
        gap: spacing[2],
      }}
    >
      <Text
        accessibilityLiveRegion="polite"
        testID="breathing-phase"
        style={[type.small, styles.rtl, { color: colors.ink2 }]}
      >
        {state.complete ? t("emergency.breathing.done") : phase?.title}
      </Text>
      <Text
        accessibilityLiveRegion="polite"
        testID="breathing-remaining"
        style={{ fontFamily: NUMERAL_FONT, fontSize: 44, lineHeight: 48, color: colors.ink }}
      >
        {state.remaining}
      </Text>
      <Caption>{`${state.cycle} / ${breathing.cycles}`}</Caption>
      <Button
        label={state.active ? t("emergency.breathing.pause") : t("emergency.breathing.start")}
        testID="breathing-toggle"
        onPress={() =>
          setState((current) =>
            current.complete
              ? { ...initial(), active: true }
              : { ...current, active: !current.active },
          )
        }
      />
      <Button
        variant="secondary"
        label={t("emergency.breathing.reset")}
        testID="breathing-reset"
        onPress={() => setState(initial())}
      />
    </View>
  );
}
