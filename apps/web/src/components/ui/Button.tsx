import type { ButtonHTMLAttributes } from "react";

/**
 * Pill buttons (D58). `primary` is the forest/lime brand action, `ink` the dark pill the references
 * use for the one main action on a screen, `secondary` a frosted pill, `text` a link-like button.
 */
type Variant = "primary" | "ink" | "secondary" | "text";

const BASE =
  "inline-flex min-h-[48px] items-center justify-center gap-2 rounded-pill px-6 text-body font-semibold transition-colors duration-fast ease-quiet disabled:cursor-not-allowed disabled:opacity-60";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-primary text-onPrimary hover:bg-primaryHover",
  ink: "bg-ink text-bg hover:opacity-90",
  secondary: "glass text-ink hover:bg-surface2",
  text: "px-2 text-primary underline-offset-4 hover:underline",
};

export function Button({
  variant = "primary",
  className = "",
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return <button type={type} className={`${BASE} ${VARIANTS[variant]} ${className}`} {...props} />;
}
