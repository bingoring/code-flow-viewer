// A fake of the elements the focus keeper looks at (src/web/focusKeeper.ts), for tests without a DOM.
import type { FocusNode } from "../../src/web/focusKeeper";

/** A fake element: its place in the tree as the selectors of its ancestors, and whether it is still drawn. */
export function fakeTree() {
  const nodes = new Map<string, FocusNode & { connected: boolean }>();
  const node = (name: string, inside: string[]): FocusNode & { connected: boolean } => {
    const n = {
      name,
      id: name,
      connected: true,
      get isConnected() {
        return this.connected;
      },
      focus() {},
      closest: (selector: string) => {
        const container = inside.find((c) => c.startsWith(selector));
        return container ? (nodes.get(container) ?? null) : null;
      },
      querySelector: (selector: string) => nodes.get(`${name} ${selector}`) ?? null,
    };
    nodes.set(name, n);
    return n;
  };
  /** A page that has nothing else with the id of a heading that went. */
  const page = { getElementById: (_id: string): FocusNode | null => null };
  return { node, nodes, page };
}
