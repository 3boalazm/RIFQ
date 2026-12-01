"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Fields";
import { t } from "@/lib/copy";
import type { LibraryHalt } from "@/lib/library-access";
import { consentsPath } from "@/lib/participant";

/** A guest (no verified email) is told how to get access; no library request is made. */
export function LibraryGuest() {
  return (
    <Card data-testid="library-guest">
      <p className="text-body text-ink2">{t("library.guest")}</p>
      <Link
        className="mt-4 inline-flex min-h-[48px] items-center rounded-pill bg-primary px-6 font-semibold text-onPrimary"
        href="/participant/register"
      >
        {t("library.register")}
      </Link>
    </Card>
  );
}

/** The screen for a library request that failed with `halt`. */
export function LibraryHaltView({
  halt,
  notFoundText,
  onRetry,
}: {
  halt: LibraryHalt;
  notFoundText: string;
  onRetry: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    if (halt === "consent") router.replace(consentsPath(pathname ?? "/participant/library"));
  }, [halt, pathname, router]);
  if (halt === "consent") return null;
  if (halt === "verify") return <LibraryGuest />;
  if (halt === "referral") {
    return (
      <Card data-testid="library-referral">
        <p className="text-body text-ink2">{t("library.referral")}</p>
        <Link
          className="mt-3 inline-flex min-h-[44px] items-center font-semibold text-primary underline"
          href="/participant/result"
        >
          {t("library.referral.result")}
        </Link>
      </Card>
    );
  }
  if (halt === "notFound") {
    return (
      <Card data-testid="library-not-found">
        <p className="text-body text-ink2">{notFoundText}</p>
      </Card>
    );
  }
  return (
    <Card data-testid="library-error">
      <p className="text-body text-ink2" role="alert">
        {t("library.error")}
      </p>
      <div className="mt-3">
        <Button variant="secondary" onClick={onRetry}>
          {t("common.retry")}
        </Button>
      </div>
    </Card>
  );
}
