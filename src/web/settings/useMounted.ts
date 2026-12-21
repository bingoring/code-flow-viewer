// An answer that comes after its part of the settings went changes nothing of it (R228: late answers move nothing).
import { useEffect, useRef, type RefObject } from "react";

/** True while the component is drawn. */
export function useMounted(): RefObject<boolean> {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}
