import { redirect } from "next/navigation";

/** The review build opens on the case list; `/` is only a redirect (neutral, no topic words). */
export default function Home() {
  redirect("/cases");
}
