"use client";

import { useEffect, useRef, useState } from "react";
import { n } from "@/components/participant/TrackingForms";
import { Button } from "@/components/ui/Button";
import { t } from "@/lib/copy";

/**
 * The interactive shells of two emergency tools (ARENA-MASTER §007). They are interface only: the
 * tool's instructions are the steps the API sends (the consultant's text), and nothing here scores,
 * times or judges the participant. Neither shell stores or sends anything; logging a use stays the
 * screen's «استخدم هذه الأداة» with the craving before and after.
 */

const TILES = 9;
const FIRST_LENGTH = 3;
const randomTile = () => Math.floor(Math.random() * TILES);
const newSequence = (length: number) => Array.from({ length }, randomTile);

type Phase = "idle" | "watch" | "repeat";

/**
 * «لعبة تشغل الذاكرة العاملة»: a 3×3 board lights a sequence, the participant repeats it, and a
 * correct round makes the next one a tile longer. A miss replays the same length — no penalty, no
 * score kept. Screen-reader users hear the tile numbers of the sequence instead of seeing it.
 */
export function FocusGame() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [sequence, setSequence] = useState<number[]>([]);
  const [lit, setLit] = useState<number | null>(null);
  const [entered, setEntered] = useState(0);
  const [message, setMessage] = useState("");
  const timers = useRef<number[]>([]);

  const clear = () => {
    timers.current.forEach((id) => window.clearTimeout(id));
    timers.current = [];
  };
  useEffect(() => clear, []);

  const play = (next: number[]) => {
    clear();
    setSequence(next);
    setEntered(0);
    setPhase("watch");
    next.forEach((tile, index) => {
      timers.current.push(window.setTimeout(() => setLit(tile), 500 + index * 800));
      timers.current.push(window.setTimeout(() => setLit(null), 500 + index * 800 + 550));
    });
    timers.current.push(window.setTimeout(() => setPhase("repeat"), 500 + next.length * 800));
  };

  const press = (tile: number) => {
    if (phase !== "repeat") return;
    if (sequence[entered] !== tile) {
      setMessage(t("emergency.game.retry"));
      play(newSequence(sequence.length));
      return;
    }
    if (entered + 1 === sequence.length) {
      setMessage(t("emergency.game.correct"));
      play(newSequence(sequence.length + 1));
      return;
    }
    setEntered(entered + 1);
  };

  const stop = () => {
    clear();
    setLit(null);
    setPhase("idle");
    setMessage("");
  };

  return (
    <div className="mt-4 flex flex-col gap-3" data-testid="focus-game">
      {phase === "idle" ? (
        <Button
          variant="secondary"
          className="self-start"
          onClick={() => {
            setMessage("");
            play(newSequence(FIRST_LENGTH));
          }}
        >
          {t("emergency.game.start")}
        </Button>
      ) : (
        <>
          <p className="text-small font-medium text-ink" aria-live="polite">
            {phase === "watch" ? t("emergency.game.watch") : t("emergency.game.repeat")}
            <span className="ms-2 text-ink2">
              {t("emergency.game.length", { count: n(sequence.length) })}
            </span>
          </p>
          {/* Heard instead of seen: the same sequence as tile numbers. */}
          <p className="sr-only" aria-live="polite">
            {phase === "watch"
              ? t("emergency.game.sequence", {
                  tiles: sequence.map((tile) => n(tile + 1)).join("، "),
                })
              : ""}
          </p>
          <div className="grid w-full max-w-[280px] grid-cols-3 gap-2" dir="ltr">
            {Array.from({ length: TILES }, (_, tile) => (
              <button
                key={tile}
                type="button"
                disabled={phase !== "repeat"}
                onClick={() => press(tile)}
                aria-label={t("emergency.game.tile", { number: n(tile + 1) })}
                data-lit={lit === tile ? "true" : "false"}
                className={`aspect-square rounded-lg border-2 transition-colors duration-150 ${
                  lit === tile
                    ? "border-primary bg-primary"
                    : "border-line bg-surface2 enabled:hover:border-primary enabled:active:bg-primarySoft"
                }`}
              />
            ))}
          </div>
          {message ? (
            <p role="status" className="text-small text-ink2">
              {message}
            </p>
          ) : null}
          <Button variant="secondary" className="self-start" onClick={stop}>
            {t("emergency.game.stop")}
          </Button>
        </>
      )}
    </div>
  );
}

/**
 * «تمرين الدفع والاقتراب»: the shell of the push / approach movement. One card moves away on
 * «ادفع بعيداً» and one comes close on «قرّب إليك»; the cards carry no picture and no wording of
 * their own — the near card shows the participant's personal reminder when this device has one.
 * What to imagine, and how often, is the consultant's text in the steps above.
 */
export function PushPull({ reminder }: { reminder: string }) {
  const [running, setRunning] = useState(false);
  const [side, setSide] = useState<"push" | "pull">("push");
  const [moved, setMoved] = useState(false);
  const [rounds, setRounds] = useState(0);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const act = () => {
    if (moved) return;
    setMoved(true);
    timer.current = window.setTimeout(() => {
      setMoved(false);
      if (side === "pull") setRounds((count) => count + 1);
      setSide(side === "push" ? "pull" : "push");
    }, 900);
  };

  if (!running) {
    return (
      <div className="mt-4 flex flex-col gap-2" data-testid="push-pull">
        <Button
          variant="secondary"
          className="self-start"
          onClick={() => {
            setRounds(0);
            setSide("push");
            setRunning(true);
          }}
        >
          {t("emergency.aat.start")}
        </Button>
        <p className="text-caption text-ink3">{t("emergency.aat.note")}</p>
      </div>
    );
  }

  return (
    <div className="mt-4 flex flex-col gap-3" data-testid="push-pull">
      <div className="flex h-44 items-center justify-center overflow-hidden rounded-lg bg-surface2">
        {side === "push" ? (
          <div
            aria-hidden="true"
            className={`h-28 w-40 rounded-xl border border-line bg-surface shadow-1 transition-all duration-700 ease-quiet motion-reduce:transition-none ${
              moved ? "scale-[0.2] opacity-0" : "scale-100 opacity-100"
            }`}
          />
        ) : (
          <div
            className={`flex h-28 w-40 items-center justify-center rounded-xl bg-primary p-3 text-center text-small font-medium text-onPrimary shadow-1 transition-all duration-700 ease-quiet motion-reduce:transition-none ${
              moved ? "scale-125 opacity-100" : "scale-50 opacity-60"
            }`}
          >
            {reminder.trim() ? (
              <span className="line-clamp-4">{reminder}</span>
            ) : (
              <span aria-hidden="true" className="orb-accent h-12 w-12 rounded-pill" />
            )}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={act} disabled={moved} data-testid="push-pull-act">
          {side === "push" ? t("emergency.aat.push") : t("emergency.aat.pull")}
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            if (timer.current !== null) window.clearTimeout(timer.current);
            setMoved(false);
            setRunning(false);
          }}
        >
          {t("emergency.game.stop")}
        </Button>
        <p className="numeric text-small text-ink2" role="status">
          {t("emergency.aat.count", { count: n(rounds) })}
        </p>
      </div>
    </div>
  );
}
