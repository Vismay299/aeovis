"use client";

import * as React from "react";
import { ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/shared/utils";
import { NARROW, backToTopShown } from "./backToTopVisibility";

/**
 * A round button that springs in once the content pane has scrolled a screen
 * or so, and takes the reader back to the top. It watches the app's scroll
 * pane (#app-content), not the window: the shell scrolls inside that pane.
 *
 * `floating` (the shell, md and up) sits in the pane's corner beside the
 * content column. Below md a floating button can only sit over the content
 * (qa05-5), so there the mobile top bar carries it instead (`bar`), where it
 * never covers anything.
 */
export function BackToTop({
  scrollerId = "app-content",
  threshold = 640,
  placement = "floating",
}: {
  scrollerId?: string;
  threshold?: number;
  placement?: "floating" | "bar";
}) {
  const [shown, setShown] = React.useState(false);

  React.useEffect(() => {
    const scroller = document.getElementById(scrollerId);
    if (!scroller) return;
    const narrow = window.matchMedia?.(NARROW);
    let previousTop = scroller.scrollTop;
    let wasShown = false;
    const onScroll = () => {
      const top = scroller.scrollTop;
      wasShown = backToTopShown({
        top,
        previousTop,
        wasShown,
        threshold,
        narrow: placement === "floating" && Boolean(narrow?.matches),
        atEnd: top + scroller.clientHeight >= scroller.scrollHeight - 2,
      });
      previousTop = top;
      setShown(wasShown);
    };
    onScroll();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [scrollerId, threshold, placement]);

  const bar = placement === "bar";
  return (
    <Button
      size={bar ? "icon-sm" : "icon"}
      variant={bar ? "ghost" : "default"}
      aria-label="Back to top"
      aria-hidden={!shown}
      tabIndex={shown ? 0 : -1}
      onClick={() => {
        const scroller = document.getElementById(scrollerId);
        const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        scroller?.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
      }}
      className={cn(
        "rounded-full transition-[opacity,translate,scale] duration-300 ease-(--ease-spring) motion-reduce:transition-none",
        bar
          ? "ml-auto"
          : "absolute right-5 bottom-5 z-30 hidden shadow-lg md:inline-flex",
        shown ? "opacity-100" : bar ? "pointer-events-none scale-75 opacity-0" : "pointer-events-none translate-y-4 scale-75 opacity-0",
      )}
    >
      <ArrowUp />
    </Button>
  );
}

export default BackToTop;
