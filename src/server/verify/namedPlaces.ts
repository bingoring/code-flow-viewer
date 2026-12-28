import type { NodeKind } from "../../shared/analyzerSchema";
import { METHODS, stringHolds, type Needle } from "../../shared/locator";
import { isMark, isWord, wholeOf, type Scan, type Token } from "./codeScan";
import { declarationAround, fits, MAX_PLACES, RANK, type Place } from "./endpointPlaces";
import { functionAt, methodEnd } from "./functionAt";
import { conditionUnit, unitAt, withoutChildren } from "./ownUnits";
import { RegisteredNames, registers } from "./registeredNames";
import type { StatementReader, Unit } from "./statementReader";
import { isDot } from "./useOrder";

// R406 (R-1): the places of a statement that hold the name of an event, an action, a job or the route of a screen.

/** Whether the name at `i` is one that the body of another registration sends or tells: `socket.on("join", (room) => room.emit("paid"))`. */
function isInAnother(reader: StatementReader, i: number): boolean {
  const around = reader.callsAround(i);
  const [own] = around;
  if (own === undefined || own.isInFunction || registers(reader.nameOf(own.call))) return false;
  const { tokens, pair } = reader.scan;
  const names = ({ open }: { open: number }): boolean => {
    for (let j = open + 1; j < pair[open]!; j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1) if (tokens[j]!.kind === "string") return true;
    return false;
  };
  return around.some(({ call, isInFunction }) => isInFunction && names(call) && (registers(reader.nameOf(call)) || METHODS.has(reader.nameOf(call).toUpperCase()))) && conditionUnit(reader, i) === undefined;
}

/**
 * The places that register the name, those that say just that and the outer ones first; none when there are too many. `file` are
 * the tokens of the whole file, in which those of the statement begin at `offset`.
 */
export function namedPlaces(reader: StatementReader, kind: NodeKind, name: Needle, route: string | null, file: Scan | null, offset: number | null, isCode: (t: Token) => boolean): Place[] {
  const { tokens, parent } = reader.scan;
  const depthOf = (i: number): number => {
    let depth = 0;
    for (let open = parent[i]!; open !== -1 && depth < 100; open = parent[open]!) depth++;
    return depth;
  };
  const isIt = (t: Token): boolean => {
    if (t.kind === "string") return stringHolds(wholeOf(t), name) && (route === null || fits(wholeOf(t), route) < RANK.other);
    return t.kind === "word" && route === null && t.text === name.text;
  };
  const at = tokens.flatMap((t, i) => (isCode(t) && isIt(t) ? [i] : []));
  if (at.length > MAX_PLACES) return [];
  const rankOf = (t: Token): number => (route === null ? (wholeOf(t) === name.text ? 0 : 1) : fits(wholeOf(t), route));
  const names = new RegisteredNames(reader, file, kind === "screen" ? "screen" : "name", offset);
  return at
    .filter((i) => names.isAt(i) && (kind === "screen" || !isInAnother(reader, i)))
    .map((i): Place => {
      const unit = unitAt(reader, i);
      const rank = rankOf(tokens[i]!) * 1000 + depthOf(i);
      // `@OnEvent("paid")`: the function below it.
      if (unit !== null && unit.call !== null && reader.isDecorator(unit.call)) return { rank, at: i, ...declarationAround(reader.scan, unit.call.name), call: unit.call, paths: null };
      return { rank, at: i, ...(unit ?? NO_UNIT), parts: unit === null ? [] : route === null ? [unit] : withoutChildren(reader.scan, unit), paths: null };
    });
}

const NO_UNIT: Unit = { start: 0, end: 0, call: null };

/**
 * What a value that a file exports has for one method, where it says which method is what: `nc().get(list).post(create)`,
 * `allow({ GET: list, POST: create })`, `(req, res) => (req.method === "GET" ? list(req) : create(req))`. The whole value where
 * it says nothing of methods, and nothing where it only says something of others.
 */
function ofMethod(reader: StatementReader, unit: Unit, method: string): Unit[] {
  const { scan } = reader;
  const { tokens, parent } = scan;
  let isNamed = false;
  const out: Unit[] = [];
  let bodyEnd = unit.runs === true ? unit.end : unit.start;
  for (let i = unit.start; i < unit.end; i++) {
    if (i >= bodyEnd) bodyEnd = functionAt(scan, i)?.end ?? Math.max(bodyEnd, methodEnd(scan, i) + 1);
    const t = tokens[i]!;
    const name = t.text.toUpperCase();
    if ((t.kind !== "word" && t.kind !== "string") || !METHODS.has(name)) continue;
    const isInFunction = i < bodyEnd;
    const call = reader.callAt(i);
    const isCall = call !== undefined && isDot(tokens[i - 1]);
    const open = parent[i]!;
    const isKey = open !== -1 && isMark(tokens[open], "{") && !isDot(tokens[i - 1]) && !isDot(tokens[i + 1]) && (!isInFunction || t.text === name);
    const says = isCall ? !isInFunction : isKey || (t.kind === "string" && (!isInFunction || isWord(tokens[i - 1], "case") || conditionUnit(reader, i) !== undefined));
    if (!says) continue;
    isNamed = true;
    if (name !== method) continue;
    const own = isCall ? { start: call.open + 1, end: call.close, call } : unitAt(reader, i);
    if (own !== null && own.start >= unit.start && own.end <= unit.end) out.push(own);
  }
  return isNamed ? out : [unit];
}

/** What a file exports that a framework registers by the path of the file: the function of a method, or its default. */
export function exportedUnits(reader: StatementReader, method: string | null, isCode: (t: Token) => boolean): Unit[] {
  const { scan } = reader;
  const { tokens, parent } = scan;
  const out: Unit[] = [];
  for (let i = 0; i < tokens.length && out.length < MAX_PLACES; i++) {
    if (!isWord(tokens[i]) || !isCode(tokens[i]!)) continue;
    const { text } = tokens[i]!;
    if (method !== null && text === method) {
      // `export { list as GET }`, `export const { GET, POST } = handlers(auth)`
      if (isWord(tokens[i - 1], "as")) out.push({ start: i - 2, end: i + 1, call: null });
      const open = parent[i]!;
      const unit = open === -1 || !isMark(tokens[scan.pair[open]! + 1], "=") ? unitAt(reader, i) : unitAt(reader, open);
      out.push({ start: i, end: i + 1, call: null });
      if (unit !== null && (open === -1 || unit.start > scan.pair[open]!)) out.push(...ofMethod(reader, unit, method));
    }
    const isDefault = isWord(tokens[i], "default") && (isWord(tokens[i - 1], "export") || isMark(tokens[i - 1], "."));
    if (isDefault || (text === "exports" && isWord(tokens[i - 2], "module"))) {
      const start = isMark(tokens[i + 1], "=") ? i + 2 : i + 1;
      const unit = { start, end: reader.statementEnd(start), call: null };
      out.push(...(method === null ? [unit] : ofMethod(reader, unit, method)));
    }
  }
  return out;
}
