/**
 * Shared layout for the privacy and terms pages: site chrome, brand eyebrow,
 * title, revision date, body and back link. The two pages differ only in copy,
 * so they pass that copy as children rather than repeating this shell.
 */

import Link from "next/link";
import { SiteNav } from "@/components/landing/SiteNav";
import { SiteFooter } from "@/components/landing/SiteFooter";
import { LEGAL_CONTACT_EMAIL, LEGAL_LAST_UPDATED } from "@/server/legal";

/** The one place the contact address is turned into a mailto link. */
export function LegalContact() {
  return <a href={`mailto:${LEGAL_CONTACT_EMAIL}`}>{LEGAL_CONTACT_EMAIL}</a>;
}

const LEGAL_DATE = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });

/** "2026-10-22" (a policy version) reads as "October 22, 2026", the same as the terms page;
 *  anything else is shown as given. */
export function formatLegalDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ""));
  if (!match) return value;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return Number.isNaN(date.getTime()) ? value : LEGAL_DATE.format(date);
}

export default function LegalPage({ eyebrow, title, updated = LEGAL_LAST_UPDATED, children }) {
  return (
    <>
      <SiteNav />
      <main className="legal-page shell">
        <p className="tag tag--brand">{eyebrow}</p>
        <h1>{title}</h1>
        <p className="legal-page__updated">Last updated: {formatLegalDate(updated)}</p>
        {children}
        <p className="legal-page__back"><Link href="/">Back to Perceev</Link></p>
      </main>
      <SiteFooter />
    </>
  );
}
