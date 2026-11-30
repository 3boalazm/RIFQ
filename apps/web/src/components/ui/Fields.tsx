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
    <span className="inline-flex items-center rounded-pill bg-warning/12 px-3 py-1 text-caption font-medium text-warning">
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
    <Card className="flex flex-col items-center gap-3 text-center">
      <svg
        aria-hidden="true"
        viewBox="0 0 120 60"
        className="h-16 w-32 text-line"
        role="presentation"
      >
        <path d="M4 48h112M16 40h88M28 32h64" stroke="currentColor" strokeWidth="2" fill="none" />
      </svg>
      <h2 className="text-h3 font-semibold text-ink">{title}</h2>
      <p className="max-w-reading text-body text-ink2">{body}</p>
      {action}
    </Card>
  );
}

export function Loading({ label }: { label: string }) {
  return (
    <p role="status" aria-live="polite" className="text-body text-ink2">
      {label}
    </p>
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
