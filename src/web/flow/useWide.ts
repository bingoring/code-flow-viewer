// Whether the code column is wide enough for before and after side by side (2-8 R255).
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { leaveHunk } from "./keepPlace";

/** False until the element was measured, which is before it is seen. */
export function useWide(from: number): [ref: RefObject<HTMLDivElement | null>, wide: boolean] {
  const ref = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current!;
    let was = false;
    const measure = (): void => {
      const now = element.clientWidth >= from;
      if (now !== was) leaveHunk();
      setWide((was = now));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [from]);
  return [ref, wide];
}
