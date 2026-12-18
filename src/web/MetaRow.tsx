// R190: the meta row. Items are parted by space alone (the gap of its class), with no glyph between them; a 「, 」 off the
// screen keeps a screen reader from running them together. R194, R215 and R220 use it too.
import { Fragment, type ReactNode } from "react";

/**
 * `items` that are null, undefined or false are left out, with their separator. `role` makes the row a live region
 * (R194: the band's 「status」, drawn empty before anything is said in it).
 */
export function MetaRow({ items, className, role }: { items: ReactNode[]; className?: string; role?: "status" }) {
  const shown = items.filter((item) => item !== null && item !== undefined && item !== false);
  return (
    <p role={role} className={className}>
      {shown.map((item, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="visually-hidden">, </span>}
          <span>{item}</span>
        </Fragment>
      ))}
    </p>
  );
}
