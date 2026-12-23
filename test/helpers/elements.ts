// The elements a view draws, with their handlers, for tests without a DOM: static markup shows no handler. The views have
// no hooks, so their functions can be called. A component that has some cannot: it is the one looked for, or left out.
import { isValidElement, type JSXElementConstructor, type ReactElement, type ReactNode } from "react";

/** Every element of `type` under `node`, in the order they are drawn. Those of `type` and of `leaveOut` are not gone into. */
export function elementsOf<P>(node: ReactNode, type: JSXElementConstructor<P> | string, leaveOut: readonly unknown[] = []): ReactElement<P>[] {
  if (Array.isArray(node)) return node.flatMap((n: ReactNode) => elementsOf<P>(n, type, leaveOut));
  if (!isValidElement<P & { children?: ReactNode }>(node) || leaveOut.includes(node.type)) return [];
  if (node.type === type) return [node];
  if (typeof node.type === "function") return elementsOf<P>((node.type as (props: unknown) => ReactNode)(node.props), type, leaveOut);
  return elementsOf<P>(node.props.children, type, leaveOut);
}
