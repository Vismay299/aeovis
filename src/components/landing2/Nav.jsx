"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Menu, X } from "lucide-react";
import { PerceevMark } from "@/components/app/brand/PerceevLogo";

const LINKS = [
  { href: "#shift", label: "Why now" },
  { href: "#probe", label: "How it works" },
  { href: "#evidence", label: "Evidence" },
  { href: "#studio", label: "Studio" },
];

/* Pages the bar has no room for, listed only in the narrow-screen menu. */
const PAGES = [
  { href: "/methodology", label: "Methodology" },
  { href: "/use-cases", label: "Use cases" },
  { href: "/demo", label: "Demo" },
];

/* The bar hides its links at this width and shows the menu button instead. */
const NARROW = "(max-width: 900px)";

/** `base` prefixes the section links, so pages other than home link to "/#shift". */
export default function Nav({ base = "" }) {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const headerRef = useRef(null);
  const toggleRef = useRef(null);
  const sheetRef = useRef(null);
  const sheetId = useId();

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const close = useCallback((returnFocus = false) => {
    setOpen(false);
    if (returnFocus) toggleRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    // Move focus into the menu so a keyboard user lands on its first link.
    sheetRef.current?.querySelector("a")?.focus();

    const onKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close(true);
      }
    };
    const onPointer = (event) => {
      if (!headerRef.current?.contains(event.target)) close(false);
    };
    // Widening past the breakpoint hides the button; the menu goes with it.
    const mq = window.matchMedia(NARROW);
    const onWiden = () => { if (!mq.matches) close(false); };

    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    mq.addEventListener("change", onWiden);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
      mq.removeEventListener("change", onWiden);
    };
  }, [open, close]);

  /* Tabbing out of the header closes the menu, so it never hangs open over
     content the keyboard has moved on to. */
  const onBlur = (event) => {
    if (open && event.relatedTarget && !headerRef.current?.contains(event.relatedTarget)) close(false);
  };

  const onPick = () => close(false);

  return (
    <header
      ref={headerRef}
      className="lp2-nav"
      data-scrolled={scrolled ? "true" : "false"}
      data-open={open ? "true" : "false"}
      onBlur={onBlur}
    >
      <div className="lp2-nav__bar">
        <Link href="/" className="lp2-nav__brand" aria-label="Perceev home">
          <PerceevMark className="lp2-nav__mark" aria-hidden="true" />
          <span>perceev</span>
        </Link>
        <nav aria-label="Sections" className="lp2-nav__links">
          {LINKS.map((l) => (
            <a key={l.href} href={`${base}${l.href}`}>{l.label}</a>
          ))}
          <Link href="/methodology">Methodology</Link>
        </nav>
        <div className="lp2-nav__actions">
          <Link href="/login" className="lp2-nav__signin">Sign in</Link>
          <Link href="/scan" className="lp2-btn lp2-btn--sm">Free scan</Link>
          <button
            ref={toggleRef}
            type="button"
            className="lp2-nav__menu"
            aria-expanded={open}
            aria-controls={sheetId}
            aria-label={open ? "Close menu" : "Open menu"}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
          </button>
        </div>
      </div>

      <div ref={sheetRef} id={sheetId} className="lp2-nav__sheet" hidden={!open}>
        <nav aria-label="Menu">
          <ul className="lp2-nav__sheetlist">
            {LINKS.map((l) => (
              <li key={l.href}>
                <a href={`${base}${l.href}`} onClick={onPick}>{l.label}</a>
              </li>
            ))}
            {PAGES.map((p) => (
              <li key={p.href}>
                <Link href={p.href} onClick={onPick}>{p.label}</Link>
              </li>
            ))}
          </ul>
          <div className="lp2-nav__sheetactions">
            <Link href="/login" className="lp2-nav__sheetsecondary" onClick={onPick}>Sign in</Link>
            <Link href="/signup" className="lp2-nav__sheetsecondary" onClick={onPick}>Create account</Link>
            <Link href="/scan" className="lp2-btn" onClick={onPick}>Run a free scan</Link>
          </div>
        </nav>
      </div>
    </header>
  );
}
