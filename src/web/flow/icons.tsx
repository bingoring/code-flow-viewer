// The icons of the flow screen: 16px grid, one stroke set, colored by the text around them. Every use has words beside it
// or in the name of its button, so the icons themselves are hidden from assistive technology.
import type { ReactNode } from "react";

const SHAPES = {
  check: <path d="M4 8.5 7 11.5 12.5 5" />,
  question: <><path d="M5.6 6a2.4 2.4 0 1 1 3.3 2.2c-.6.3-.9.7-.9 1.3" /><path d="M8 12v.1" /></>,
  error: <><path d="M8 4v5" /><path d="M8 12v.1" /></>,
  /** "Not equal": the file is no longer the analyzed one. */
  changed: <path d="M3.5 6h9M3.5 10h9M10.5 3l-5 10" />,
  chevron: <path d="m6 4 4 4-4 4" />,
  plus: <path d="M8 3.5v9M3.5 8h9" />,
  minus: <path d="M3.5 8h9" />,
  fit: <path d="M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof SHAPES;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className={`icon icon-${name}`} viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      {SHAPES[name]}
    </svg>
  );
}
