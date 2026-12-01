import { SceneImage } from "@/components/participant/SceneImage";
import { Card, ExperimentalBadge } from "@/components/ui/Fields";
import { t } from "@/lib/copy";

/**
 * The opening card of a participant screen (D58, Travel / Aisha references): an editorial title and
 * its line on the start side, the screen's scene as a tile on the end side — a square on phones, a
 * wider tile from tablets up — so the scene never becomes a thin cropped strip.
 */
export function PageHeader({
  title,
  intro,
  image,
  orb = false,
  experimental = true,
  badge,
  children,
}: {
  title: string;
  intro?: string;
  image: string;
  orb?: boolean;
  experimental?: boolean;
  /** The badge's own wording when the screen names its approval state more precisely. */
  badge?: string;
  children?: React.ReactNode;
}) {
  return (
    <Card className="grid grid-cols-[minmax(0,1fr)_88px] items-center gap-4 sm:grid-cols-[minmax(0,1fr)_220px] sm:gap-6">
      <div className="flex flex-col gap-2">
        {experimental ? (
          <span className="self-start">
            <ExperimentalBadge label={badge ?? t("common.experimental")} />
          </span>
        ) : null}
        <h1 className="font-display text-h1 font-bold leading-tight text-ink">{title}</h1>
        {intro ? <p className="max-w-reading text-body text-ink2">{intro}</p> : null}
        {children}
      </div>
      <SceneImage
        src={image}
        orb={orb}
        className={`h-[88px] sm:h-40 ${orb ? "" : "!rounded-xl"}`}
      />
    </Card>
  );
}
