// Whether an element is wide enough for a shape that needs more room (2-8 R255).
import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** False until the element was measured, which is before it is seen. */
export function useWide(from: number): [ref: RefObject<HTMLDivElement | null>, wide: boolean] {
  const ref = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current!;
    const measure = (): void => setWide(element.clientWidth >= from);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [from]);
  return [ref, wide];
}
