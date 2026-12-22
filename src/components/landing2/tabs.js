"use client";

import { useId, useRef } from "react";

/**
 * WAI-ARIA tabs for the home page's tab strips: roving tabindex (only the
 * selected tab is in the Tab order), Left/Right/Home/End move and select, and
 * each tab is linked to its panel through aria-controls / aria-labelledby.
 *
 * `keys` is the ordered list of tab keys, `selected` the current key and
 * `onSelect(key)` selects one.
 */
export function useTabs(keys, selected, onSelect) {
  const base = useId();
  const refs = useRef(new Map());
  const tabId = (key) => `${base}-tab-${key}`;
  const panelId = `${base}-panel`;

  const move = (from, step) => {
    const i = keys.indexOf(from);
    const next = step === "first" ? 0 : step === "last" ? keys.length - 1 : (i + step + keys.length) % keys.length;
    const key = keys[next];
    onSelect(key);
    refs.current.get(key)?.focus();
  };

  const onKeyDown = (key) => (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1, Home: "first", End: "last" }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    move(key, step);
  };

  const tabProps = (key) => ({
    id: tabId(key),
    role: "tab",
    type: "button",
    "aria-selected": key === selected,
    "aria-controls": panelId,
    tabIndex: key === selected ? 0 : -1,
    onKeyDown: onKeyDown(key),
    onClick: () => onSelect(key),
    ref: (el) => {
      if (el) refs.current.set(key, el);
      else refs.current.delete(key);
    },
  });

  const panelProps = () => ({
    id: panelId,
    role: "tabpanel",
    "aria-labelledby": tabId(selected),
    tabIndex: 0,
  });

  return { tabProps, panelProps };
}
