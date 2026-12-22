// The icons of the screens: 16px grid, one stroke set, colored by the text around them. Every use has words beside it
// or in the name of its button, so the icons themselves are hidden from assistive technology.
import type { ReactNode } from "react";

const SHAPES = {
  check: <path d="M4 8.5 7 11.5 12.5 5" />,
  question: <><path d="M5.6 6a2.4 2.4 0 1 1 3.3 2.2c-.6.3-.9.7-.9 1.3" /><path d="M8 12v.1" /></>,
  error: <><path d="M8 4v5" /><path d="M8 12v.1" /></>,
  /** "Not equal": the file is no longer the analyzed one. */
  changed: <path d="M3.5 6h9M3.5 10h9M10.5 3l-5 10" />,
  chevron: <path d="m6 4 4 4-4 4" />,
  next: <path d="M3 8h9.5M9 4.5 12.5 8 9 11.5" />,
  plus: <path d="M8 3.5v9M3.5 8h9" />,
  minus: <path d="M3.5 8h9" />,
  close: <path d="m4.5 4.5 7 7M11.5 4.5l-7 7" />,
  expand: <path d="M9.5 3H13v3.5M13 3 9 7M6.5 13H3V9.5M3 13l4-4" />,
  collapse: <path d="M13 6.5H9.5V3M9.5 6.5 13.5 2.5M3 9.5h3.5V13M6.5 9.5l-4 4" />,
  fit: <path d="M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3" />,
  warning: <><path d="M8 2.5 14 13H2z" /><path d="M8 6.5v3M8 11.3v.1" /></>,
  // The kinds of activities, by their names.
  read: <><path d="M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4Z" /><circle cx="8" cy="8" r="1.6" /></>,
  search: <><circle cx="7" cy="7" r="4" /><path d="m10 10 3.5 3.5" /></>,
  run: <path d="M5 3.5v9l7-4.5z" />,
  edit: <path d="M3 13l.6-2.8L10.8 3 13 5.2 5.8 12.4z" />,
  external: <><path d="M9 3h4v4M13 3 7.5 8.5" /><path d="M11 9.5V13H3V5h3.5" /></>,
  // 2-6: the first branch of a session (R190) and the mark of an analysis without flows (R233).
  branch: <><circle cx="4.5" cy="3.5" r="1.5" /><circle cx="4.5" cy="12.5" r="1.5" /><circle cx="11.5" cy="5.5" r="1.5" /><path d="M4.5 5v6M11.5 7c0 2.5-2 3-7 4" /></>,
  dot: <circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof SHAPES;

/** `strokeWidth` is for the places the design draws smaller or bolder: 2.5 in a state mark, 1.5 for the branch of a meta row. */
export function Icon({ name, strokeWidth = 2 }: { name: IconName; strokeWidth?: number }) {
  return (
    <svg className={`icon icon-${name}`} viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      {SHAPES[name]}
    </svg>
  );
}
