"use client";

import * as React from "react";
import { Eye, EyeOff } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/shared/utils";

/**
 * A password field with a show/hide toggle inside its right edge. The toggle is
 * a real button (never submits the form) whose name says what it will do, and
 * `aria-pressed` says whether the password is currently shown. Every other prop
 * — id, autoComplete, aria-invalid, aria-describedby — goes to the input.
 * `toggleLabel` names the field in the toggle ("Show confirmation password"),
 * so two fields in one form never share a button name.
 */
export function PasswordInput({
  className,
  toggleLabel = "password",
  ...props
}: Omit<React.ComponentProps<"input">, "type"> & { toggleLabel?: string }) {
  const [visible, setVisible] = React.useState(false);
  const Icon = visible ? EyeOff : Eye;

  return (
    <div className="relative">
      <Input {...props} type={visible ? "text" : "password"} className={cn("pr-11", className)} />
      <button
        type="button"
        onClick={() => setVisible((shown) => !shown)}
        aria-label={`${visible ? "Hide" : "Show"} ${toggleLabel}`}
        aria-pressed={visible}
        aria-controls={props.id}
        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-lg text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <Icon className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}
