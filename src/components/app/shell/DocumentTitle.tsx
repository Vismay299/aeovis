"use client";

import { useEffect } from "react";

/**
 * Names the browser tab, and keeps the name: the root metadata <title>
 * streams in and hydrates after a client effect on a first load (and a
 * portal page streams inside portal/loading's boundary, after its own
 * metadata was sent), and would put the generic product title back.
 * `null` leaves the title alone.
 */
export function useDocumentTitle(title: string | null) {
  useEffect(() => {
    if (!title) return;
    const apply = () => {
      if (document.title !== title) document.title = title;
    };
    apply();
    const watch = new MutationObserver(apply);
    watch.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => watch.disconnect();
  }, [title]);
}

/** useDocumentTitle as an element, for server components such as not-found. */
export function DocumentTitle({ title }: { title: string }) {
  useDocumentTitle(title);
  return null;
}
