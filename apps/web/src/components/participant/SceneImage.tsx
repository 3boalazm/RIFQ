import Image from "next/image";

/**
 * A decorative scene for a card (D58): nature, texture or abstract light, never people. Purely
 * visual (empty alt), dimmed in the dark themes, and `orb` fades the edges into the card. The files
 * in public/images are already sized and compressed WebP, so they skip the image optimizer (which
 * the self-hosted image would otherwise need at runtime).
 */
export function SceneImage({
  src,
  className = "h-40",
  orb = false,
}: {
  src: string;
  className?: string;
  orb?: boolean;
}) {
  return (
    <div
      aria-hidden="true"
      className={`relative w-full overflow-hidden ${orb ? "" : "rounded-lg"} ${className}`}
      style={
        orb
          ? {
              maskImage: "radial-gradient(circle, #000 52%, transparent 70%)",
              WebkitMaskImage: "radial-gradient(circle, #000 52%, transparent 70%)",
            }
          : undefined
      }
    >
      <Image
        src={src}
        alt=""
        fill
        unoptimized
        sizes="(max-width: 768px) 100vw, 640px"
        className={`${orb ? "object-contain" : "object-cover [[data-theme=dark]_&]:brightness-75 [[data-theme=oled]_&]:brightness-[.65]"}`}
      />
    </div>
  );
}
