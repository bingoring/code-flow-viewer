import { describe, it, expect } from "vitest";
import type { Selection } from "../../src/web/flow/FlowScreen";
import { buildFlowModel } from "../../src/web/flow/model";
import { tonesOf } from "../../src/web/flow/tones";
import type { FlowGraph } from "../../src/shared/api";
import { child, entry, flowGraph, group, link, shopGraph, step } from "../helpers/flowGraph";

/** What a selection marks, as "from>to in" for a near line and "from>to in far" for one beyond it. */
function marked(flow: FlowGraph, selection: Selection | null): string[] {
  const model = buildFlowModel(flow, null);
  const tones = tonesOf(flow, model, selection);
  const ids = new Set(model.wires.map((w) => w.id));
  for (const id of tones.keys()) expect(ids.has(id), id).toBe(true);
  return [...tones].map(([id, { side, near }]) => `${id} ${side}${near ? "" : " far"}`).sort();
}
const stepOf = (stepId: number): Selection => ({ kind: "step", stepId });

describe("R261: the lines a link runs along", () => {
  it("R261: a link that leaves an owner of groups runs through all of them, one into a group ends there", () => {
    const flow = flowGraph({
      steps: [step(1), group(2, 1), child(3, 2, 0), group(4, 1), child(5, 4, 0), step(6)],
      links: [link(1, 3, null, "register"), link(1, 5, null, "register"), link(1, 6), link(3, 6)],
      entries: [entry(1, "main")],
    });
    expect(buildFlowModel(flow, null).linkWires).toEqual([["1>2"], ["1>2", "2>4"], ["1>2", "2>4", "4>6"], ["2>6"]]);
  });

  it("R261: a link between two steps of one group stays inside its card, and the second group of a child is reached through the first", () => {
    const flow = flowGraph({
      steps: [step(1), group(2, 1), child(3, 2, 0), child(4, 2, 1), group(5, 3), child(6, 5, 0), group(7, 3), child(8, 7, 0), step(9)],
      links: [link(3, 4), link(3, 8, null, "register"), link(3, 9), link(9, 4)],
      entries: [entry(1, "main")],
    });
    expect(buildFlowModel(flow, null).linkWires).toEqual([[], ["2>5", "5>7"], ["2>9"], ["1>2"]]);
  });

  it("R261: a link of a step to itself has no line, and each line of the shop's links is drawn", () => {
    expect(buildFlowModel(flowGraph({ steps: [step(1)], links: [link(1, 1)] }), null).linkWires).toEqual([[]]);
    const { linkWires, wires } = buildFlowModel(shopGraph(), null);
    expect(linkWires).toHaveLength(14);
    expect(linkWires.map((ids) => ids.at(-1))).toEqual(shopGraph().links.map((_, i) => wires.find((w) => w.links.includes(i))!.id));
  });
});

describe("R262: the lines of a selected step", () => {
  it("R262: what leads to it and away from it is near, the path beyond is far", () => {
    // 1 > 2 > 3 > 4 > 5
    const flow = flowGraph({ steps: [1, 2, 3, 4, 5].map((id) => step(id)), links: [link(1, 2), link(2, 3), link(3, 4), link(4, 5)], entries: [entry(1, "main")] });
    expect(marked(flow, stepOf(3))).toEqual(["1>2 in far", "2>3 in", "3>4 out", "4>5 out far"]);
    expect(marked(flow, stepOf(1))).toEqual(["1>2 out", "2>3 out far", "3>4 out far", "4>5 out far"]);
  });

  it("R262: a path that leaves the one of the step is not marked", () => {
    const flow = flowGraph({ steps: [1, 2, 3, 4].map((id) => step(id)), links: [link(1, 2), link(1, 3), link(3, 4)], entries: [entry(1, "main")] });
    expect(marked(flow, stepOf(2))).toEqual(["1>2 in"]);
    expect(marked(flow, stepOf(3))).toEqual(["1>3 in", "3>4 out"]);
  });

  it("R262: from an endpoint with filters the marked line runs through the group up to the next step, and back from there", () => {
    expect(marked(shopGraph(), stepOf(3))).toEqual([
      "10>11 out far", "11>12 out far", "12>13 out far", "1>2 in far", "2>3 in", "3>4 out", "4>8 out", "8>9 out far", "9>10 out far",
    ]);
    expect(marked(shopGraph(), stepOf(8))).toEqual(["10>11 out far", "11>12 out far", "12>13 out far", "1>2 in far", "2>3 in far", "3>4 in", "4>8 in", "8>9 out", "9>10 out far"]);
  });

  it("R262: both entries lead to a step they share", () => {
    expect(marked(shopGraph(), stepOf(10)).filter((m) => m.includes(" in"))).toEqual(["14>15 in far", "15>16 in far", "16>10 in", "1>2 in far", "2>3 in far", "3>4 in far", "4>8 in far", "8>9 in far", "9>10 in"]);
  });

  it("R262: a line that is both comes in, and links in a circle end", () => {
    const flow = flowGraph({ steps: [step(1), step(2), step(3)], links: [link(1, 2), link(2, 3), link(3, 1)] });
    expect(marked(flow, stepOf(2))).toEqual(["1>2 in", "2>3 out", "3>1 in far"]);
  });
});

describe("R263: other selections", () => {
  it("R263: a step inside a group has the line from its owner", () => {
    expect(marked(shopGraph(), stepOf(7))).toEqual(["1>2 in far", "2>3 in far", "3>4 in"]);
  });

  it("R263: it has that line also when no link registers it, and so has the path of the steps behind it", () => {
    const flow = flowGraph({
      steps: [step(1), step(2), group(3, 2), child(4, 3, 0), group(5, 2), child(6, 5, 0), step(7), step(8)],
      links: [link(1, 2), link(2, 4, null, "register"), link(6, 7), link(7, 8)],
      entries: [entry(1, "main")],
    });
    expect(marked(flow, stepOf(6))).toEqual(["1>2 in far", "2>3 in", "3>5 in", "5>7 out", "7>8 out far"]);
    expect(marked(flow, stepOf(8))).toEqual(["1>2 in far", "2>3 in far", "3>5 in far", "5>7 in far", "7>8 in"]);
    // And the other way: what is behind the step inside is behind its owner and its group.
    expect(marked(flow, stepOf(1))).toEqual(["1>2 out", "2>3 out far", "3>5 out far", "5>7 out far", "7>8 out far"]);
    expect(marked(flow, stepOf(2))).toEqual(["1>2 in", "2>3 out", "3>5 out", "5>7 out far", "7>8 out far"]);
    expect(marked(flow, stepOf(5))).toEqual(["1>2 in far", "2>3 in far", "3>5 in", "5>7 out", "7>8 out far"]);
  });

  it("R263: a group has the lines at its card, the path to its owner and the one behind it", () => {
    expect(marked(shopGraph(), stepOf(4))).toEqual(["10>11 out far", "11>12 out far", "12>13 out far", "1>2 in far", "2>3 in far", "3>4 in", "4>8 out", "8>9 out far", "9>10 out far"]);
  });

  it("R263: the lines from an owner to its second group lead into that group", () => {
    const flow = flowGraph({
      steps: [step(1), group(2, 1), child(3, 2, 0), group(4, 1), child(5, 4, 0), step(6)],
      links: [link(1, 3, null, "register"), link(1, 5, null, "register"), link(1, 6)],
      entries: [entry(1, "main")],
    });
    expect(marked(flow, stepOf(4))).toEqual(["1>2 in far", "2>4 in", "4>6 out"]);
    expect(marked(flow, stepOf(2))).toEqual(["1>2 in", "2>4 out", "4>6 out far"]);
  });

  it("R263: nothing, a link and an activity mark no line", () => {
    expect(marked(shopGraph(), null)).toEqual([]);
    expect(marked(shopGraph(), { kind: "wire", wireId: "3>4" })).toEqual([]);
    expect(marked(shopGraph(), { kind: "activity", seq: 4 })).toEqual([]);
  });
});
