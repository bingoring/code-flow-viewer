// Draws the detail panel to static HTML (2-5 R157~R161). Effects do not run there, so a code block is still reading.
import { renderToStaticMarkup } from "react-dom/server";
import type { FlowGraph } from "../../src/shared/api";
import { DetailPanel, type DetailPanelProps } from "../../src/web/flow/DetailPanel";
import type { Selection } from "../../src/web/flow/FlowScreen";
import { buildFlowModel } from "../../src/web/flow/model";
import { textOf } from "../helpers/html";

/** The code status reaches the marks of the cards too, as on the screen. */
export function panelProps(flow: FlowGraph, selection: Selection, o: Partial<DetailPanelProps> = {}): DetailPanelProps {
  const codeStatus = o.codeStatus?.kind === "ok" ? o.codeStatus.value : null;
  return {
    flow,
    model: buildFlowModel(flow, codeStatus),
    selection,
    explanation: null,
    repoName: (key) => `repo-${key}`,
    codeStatus: null,
    sessionView: null,
    onRetrySessionView: () => {},
    readSnippet: () => new Promise(() => {}),
    onSelect: () => {},
    onClose: () => {},
    titleRef: { current: null },
    full: false,
    onFull: () => {},
    onHold: () => {},
    ...o,
  };
}

export const drawPanel = (...args: Parameters<typeof panelProps>): string => renderToStaticMarkup(<DetailPanel {...panelProps(...args)} />);

/** The same without the button to the full and back, whose word would be in every text. It is tested with the box of the panel. */
export const drawContent = (...args: Parameters<typeof panelProps>): string => drawPanel(...args).replace(/<button type="button" class="tool" [^>]*>.*?<\/button>/, "");

/** The texts of the headings of one level, top to bottom. */
export const headings = (html: string, level = 3): string[] => [...html.matchAll(new RegExp(`<h${level}[^>]*>(.*?)</h${level}>`, "g"))].map((m) => textOf(m[1]!));

/** The text of every button. */
export const buttons = (html: string): string[] => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => textOf(m[1]!));

/** The HTML from the heading with this text to the next one of its level, or to the end. */
export function section(html: string, heading: string, level = 3): string {
  const from = [...html.matchAll(new RegExp(`<h${level}[^>]*>(.*?)</h${level}>`, "g"))].find((m) => textOf(m[1]!) === heading)?.index;
  if (from === undefined) throw new Error(`no heading ${heading}`);
  const next = html.indexOf(`<h${level}`, from + 1);
  return html.slice(from, next < 0 ? undefined : next);
}

/** The texts that stand in the font of code. */
export const codeNames = (html: string): string[] => [...html.matchAll(/<span class="code-name">(.*?)<\/span>/g)].map((m) => textOf(m[1]!));
