import { notFound } from "next/navigation";

/**
 * Any /portal address no route claims. Without this, Next answers it with the
 * root 404 outside the portal; calling notFound() here renders
 * src/app/portal/not-found.tsx inside the portal shell instead, with the
 * sidebar and a way back. Every real route outranks a catch-all segment.
 */
export default function PortalMissingPage() {
  notFound();
}
