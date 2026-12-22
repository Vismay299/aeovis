import Link from "next/link";
import { SiteNav } from "@/components/landing/SiteNav";
import { SiteFooter } from "@/components/landing/SiteFooter";

export const metadata = {
  title: "Page not found | Perceev",
};

/**
 * The 404 for any address no route claims, outside the portal (the portal
 * has its own inside its shell). It wears the public site's nav and footer
 * and the legal pages' column, so a stale link still lands on Perceev.
 */
export default function NotFound() {
  return (
    <>
      <SiteNav />
      <main className="legal-page shell">
        <p className="tag tag--brand">404</p>
        <h1>This page does not exist</h1>
        <p>The link may be out of date, or the address may have a typo.</p>
        <p className="legal-page__back">
          <Link href="/">Back to Perceev</Link>
        </p>
      </main>
      <SiteFooter />
    </>
  );
}
