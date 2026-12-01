/**
 * A decorative image that fills its positioned parent.
 *
 * Not `next/image`: its `fill` mode writes the positioning as an inline `style` attribute, which the
 * CSP refuses (`style-src-attr 'none'`, ARENA-012b). In a real (server-rendered) build the image
 * then stays `position: static` at its natural size and no longer fills its box; mock builds hid
 * this because their screens render only after the mock worker starts. The files in public/images
 * are already sized and compressed WebP, so the optimizer added nothing here.
 */
export function FillImage({
  src,
  className = "",
  priority = false,
}: {
  src: string;
  className?: string;
  /** Above the fold: load eagerly with high priority instead of lazily. */
  priority?: boolean;
}) {
  return (
    <img
      src={src}
      alt=""
      decoding="async"
      loading={priority ? "eager" : "lazy"}
      fetchPriority={priority ? "high" : undefined}
      className={`absolute inset-0 h-full w-full ${className}`}
    />
  );
}
