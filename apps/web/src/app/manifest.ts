import type { MetadataRoute } from "next";
import { ar } from "@masaha/i18n";

/**
 * Install as an app (design-guidelines §11): the name and the icon are the neutral product name
 * and its orb — nothing on the home screen names the topic. It opens on the participant home.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: ar["app.title"],
    short_name: ar["app.title"],
    lang: "ar",
    dir: "rtl",
    start_url: "/participant",
    scope: "/",
    display: "standalone",
    background_color: "#F7F4EF",
    theme_color: "#F7F4EF",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      {
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
