"use client";

import { createContext, useContext, type ReactNode } from "react";
import { cn } from "@/shared/utils";

/** True inside a PageFrame, so a second one knows it is nested. */
const InPageFrame = createContext(false);

/**
 * Standard page frame for customer app surfaces.
 * Wraps content in comfortable responsive padding and max-w-7xl / full width.
 *
 * The portal shell already wraps every page in one. A page that renders its
 * own PageFrame inside the shell gets only its className and the vertical
 * rhythm, not a second layer of padding, width and entrance: every page
 * header lines up at the same x and y.
 */
export function PageFrame({
  children,
  width = "7xl",
  className,
}: {
  children: ReactNode;
  width?: "7xl" | "full";
  className?: string;
}) {
  const nested = useContext(InPageFrame);
  if (nested) {
    return (
      <div data-slot="page-frame" data-nested="" className={cn("space-y-5", className)}>
        {children}
      </div>
    );
  }
  return (
    <div className="px-4 py-4 pb-24 md:px-6 md:py-6 md:pb-8">
      <div
        data-slot="page-frame"
        className={cn(
          "mx-auto animate-page-in space-y-5",
          width === "7xl" && "max-w-7xl",
          className
        )}
      >
        <InPageFrame.Provider value>{children}</InPageFrame.Provider>
      </div>
    </div>
  );
}
