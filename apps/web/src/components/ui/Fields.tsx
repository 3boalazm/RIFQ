"use client";

import { useLayoutEffect, useRef } from "react";
import type { HTMLAttributes, InputHTMLAttributes, ReactNode } from "react";

const FIELD =
  "min-h-[52px] w-full rounded-lg border border-transparent bg-surface2 px-5 text-body text-ink placeholder:text-ink3 focus:border-primary";

export function Field({
  label,
  hint,
  error,
  id,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; error?: string }) {
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-small font-medium text-ink">
        {label}
      </label>
      <input
        id={id}
        className={FIELD}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        {...props}
      />
      {hint ? (
        <p id={`${id}-hint`} className="text-caption text-ink3">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-small text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Forwards the remaining section attributes (`data-testid`, `aria-*`, `id`): the result page's
 * referral card is addressed by `data-testid`, and an unforwarded attribute silently vanished.
 */
export function Card({
  children,
  className = "",
  ...props
}: HTMLAttributes<HTMLElement> & { children: ReactNode; className?: string }) {
  return (
    <section
      {...props}
      className={`rounded-xl border border-line bg-surface p-6 shadow-1 [[data-theme=light]_&]:border-transparent ${className}`}
    >
      {children}
    </section>
  );
}

/** «تجريبي» badge: unapproved experimental content is always labelled (AGENTS §11). */
export function ExperimentalBadge({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center rounded-pill bg-warning/10 px-3 py-1 text-caption font-medium text-warning">
      {label}
    </span>
  );
}

export function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <Card className="flex flex-col items-center gap-4 py-10 text-center">
      {/* A quiet orb on its halo (D58) instead of bare lines: nothing here yet, nothing wrong. */}
      <span aria-hidden="true" className="relative flex h-24 w-24 items-center justify-center">
        <span className="absolute inset-0 rounded-pill bg-primarySoft" />
        <span className="orb-primary relative h-12 w-12 rounded-pill shadow-1" />
      </span>
      <h2 className="font-display text-h2 font-bold text-ink">{title}</h2>
      <p className="max-w-reading text-body text-ink2">{body}</p>
      {action}
    </Card>
  );
}

/**
 * Loading as the shape of what is coming (D58): quiet placeholder blocks instead of a bare line of
 * text. The words stay for assistive tech, which hears the status, not the shapes.
 */
export function Loading({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-3" data-testid="loading">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          aria-hidden="true"
          className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-6 shadow-1 [[data-theme=light]_&]:border-transparent"
        >
          <span className="skeleton h-5 w-2/5 rounded-pill" />
          <span className="skeleton h-3 w-full rounded-pill" />
          <span className="skeleton h-3 w-4/5 rounded-pill" />
        </div>
      ))}
    </div>
  );
}

/**
 * A bar filled to `percent`. The width is set through the DOM (CSSOM), never a style attribute:
 * the CSP forbids inline style attributes (`style-src-attr 'none'`, ARENA-012b).
 */
export function FillBar({ percent, className = "" }: { percent: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (ref.current) ref.current.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  }, [percent]);
  return (
    <span
      aria-hidden="true"
      className={`block h-1.5 overflow-hidden rounded-pill bg-surface2 ${className}`}
    >
      <span
        ref={ref}
        className="block h-full w-0 rounded-pill bg-primary transition-[width] duration-500"
      />
    </span>
  );
}

/** Rendering a Problem: title from the server, never a stack trace (ARENA-003 states). */
export function ProblemNotice({
  title,
  detail,
  action,
}: {
  title: string;
  detail?: string;
  action?: ReactNode;
}) {
  return (
    <Card className="border-danger/40">
      <h2 className="text-h3 font-semibold text-ink">{title}</h2>
      {detail ? <p className="mt-2 text-body text-ink2">{detail}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </Card>
  );
}
