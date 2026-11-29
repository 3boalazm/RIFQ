"use client";

import { useEffect, useState } from "react";
import type { components } from "@masaha/contracts";
import { Button } from "@/components/ui/Button";
import { t } from "@/lib/copy";

type Breathing = NonNullable<components["schemas"]["EmergencyBreathingTool"]["breathing"]>;
type TimerState = {
  active: boolean;
  phase: number;
  cycle: number;
  remaining: number;
  complete: boolean;
};

export function BreathingTimer({ breathing }: { breathing: Breathing }) {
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
    const id = window.setInterval(
      () =>
        setState((current) => {
          if (current.remaining > 1) return { ...current, remaining: current.remaining - 1 };
          const nextPhase = current.phase + 1;
          if (nextPhase < breathing.phases.length)
            return {
              ...current,
              phase: nextPhase,
              remaining: breathing.phases[nextPhase]!.seconds,
            };
          if (current.cycle < breathing.cycles)
            return {
              ...current,
              phase: 0,
              cycle: current.cycle + 1,
              remaining: breathing.phases[0]!.seconds,
            };
          return { ...current, active: false, remaining: 0, complete: true };
        }),
      1000,
    );
    return () => window.clearInterval(id);
  }, [breathing, state.active]);
  const phase = breathing.phases[state.phase];
  const toggle = () =>
    setState((current) =>
      current.complete ? { ...initial(), active: true } : { ...current, active: !current.active },
    );
  const reset = () => setState(initial());
  return (
    <div className="mt-3 rounded-lg bg-surface2 p-4">
      <p className="text-small text-ink2" aria-live="polite">
        {state.complete ? t("emergency.breathing.done") : phase?.title}
      </p>
      <p className="numeric mt-1 text-h2 font-bold text-ink" aria-live="polite">
        {state.remaining}
      </p>
      <p className="text-caption text-ink3">
        {state.cycle} / {breathing.cycles}
      </p>
      <div className="mt-3 flex gap-2">
        <Button onClick={toggle}>
          {state.active ? t("emergency.breathing.pause") : t("emergency.breathing.start")}
        </Button>
        <Button variant="secondary" onClick={reset}>
          {t("emergency.breathing.reset")}
        </Button>
      </div>
    </div>
  );
}
