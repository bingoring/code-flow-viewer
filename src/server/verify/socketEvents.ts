import { afterTypes, isMark, isWord, scanJs, type Scan } from "./codeScan";
import { isMember, wordsOf } from "./scopes";

// R347 (2-11, 2-12): which socket events pass the functions that `.use(` takes. Those of a socket run for each message that
// comes in from the client, those of a server or a namespace only when a client connects.

/** What a socket is told by socket.io or by itself: no message comes in. */
const OWN_EVENTS = new Set(["disconnect", "disconnecting", "error", "newListener", "removeListener"]);
/** What a server tells when a client connects. */
const CONNECTIONS = new Set(["connection", "connect"]);
const LISTENS = new Set(["on", "once", "addListener"]);
const SERVER_TYPES = ["Server", "Namespace"];
const LIBRARY = "socket.io";
/** What a library gives a server by: `socketio.listen(http)`. */
const MAKES = new Set(["listen", "attach", "of"]);
/** R366: the most names of one chain that are read. One that is longer is taken for a server. */
const MAX_CHAIN = 100;
/** `io`, `socketio`, `socketIO`: the usual name of a server, and of the function that makes one. */
const SERVER_NAME = /^(?:socket_?)?io$/i;

/** R345: each name of a file is asked for once. */
function once(ask: (scan: Scan, name: string) => boolean): (scan: Scan, name: string) => boolean {
  const files = new WeakMap<Scan, Map<string, boolean>>();
  return (scan, name) => {
    const known = files.get(scan) ?? new Map<string, boolean>();
    files.set(scan, known);
    const answer = known.get(name) ?? ask(scan, name);
    known.set(name, answer);
    return answer;
  };
}

/** Whether a name of the file stands for the whole library, which is a function that makes a server, its class or what holds it: `import a from`, `import * as a from`, `a = require(`. */
const isLibrary = once((scan, name) => {
  const { tokens } = scan;
  return wordsOf(scan, name).some((i) => {
    if (isMember(tokens, i)) return false;
    let from = i + 1;
    if (isMark(tokens[from], ",") && isMark(tokens[from + 1], "{")) from = scan.pair[from + 1]! + 1; // `import a, { b } from`
    if (isWord(tokens[from], "from") && tokens[from + 1]?.text === LIBRARY) return true;
    return isMark(tokens[i + 1], "=") && isWord(tokens[i + 2], "require") && tokens[i + 4]?.text === LIBRARY && !isMark(tokens[i + 6], ".");
  });
});

/** Whether a name of the file stands for the class of a server: `Server`, or `Hub` with `import { Server as Hub }` or `{ Server: Hub } = require(`. */
const isServerType = once((scan, name) => {
  const { tokens } = scan;
  const isRenamed = (i: number): boolean => (isWord(tokens[i - 1], "as") || isMark(tokens[i - 1], ":")) && SERVER_TYPES.some((t) => isWord(tokens[i - 2], t));
  return SERVER_TYPES.includes(name) || wordsOf(scan, name).some(isRenamed) || isLibrary(scan, name);
});

/** The last name of `a.b(c)?.d<E>(f)[0]` at `i`, the index of each name that is called, and the index after all of it. */
function readChain({ tokens, pair }: Scan, i: number): { last: string; calls: number[]; end: number; isLong?: boolean } {
  const calls: number[] = [];
  let last = i;
  let end = i + 1;
  for (let n = 0; ; n++) {
    if (n === MAX_CHAIN) return { last: "", calls, end, isLong: true };
    const open = afterTypes(tokens, end);
    if (isMark(tokens[open], "(")) {
      calls.push(last);
      end = pair[open]! + 1;
    } else if (isMark(tokens[end], "[")) end = pair[end]! + 1;
    else if (isMark(tokens[end], "!") && !isMark(tokens[end + 1], "=")) end++;
    else if ((isMark(tokens[end], ".") || isMark(tokens[end], "?.")) && isWord(tokens[end + 1])) {
      last = end + 1;
      end += 2;
    } else return { last: isWord(tokens[last]) ? tokens[last]!.text : "", calls, end };
  }
}

/** Whether one of the types at `i` is that of a server (`null | socketio.Server<A>`, `Readonly<Server>`), and the index after them. */
function readTypes(scan: Scan, i: number): { isServer: boolean; end: number } {
  let isServer = false;
  let end = i - 1;
  do {
    const type = readChain(scan, end + 1);
    isServer ||= type.isLong === true || isServerType(scan, type.last);
    end = afterTypes(scan.tokens, type.end);
    isServer ||= scan.tokens.slice(type.end, end).some((t) => t.kind === "word" && isServerType(scan, t.text));
  } while (isMark(scan.tokens[end], "|"));
  return { isServer, end };
}

/** Whether the name at `i` tells there that it is a server: `io.on("connection"`, `io: Server`, `io = new Server(`, `admin = io.of(`. */
function isServerAt(scan: Scan, i: number): boolean {
  const { tokens } = scan;
  const connects = (at: number): boolean => {
    const first = tokens[afterTypes(tokens, at + 1) + 1];
    return LISTENS.has(tokens[at]!.text) && first?.kind === "string" && CONNECTIONS.has(first.text);
  };
  const own = readChain(scan, i);
  if (own.isLong === true || own.calls.some(connects)) return true;
  let next = isMark(tokens[i + 1], "?") || isMark(tokens[i + 1], "!") ? i + 2 : i + 1;
  if (isMark(tokens[next], ":")) {
    const types = readTypes(scan, next + 1);
    if (types.isServer) return true;
    next = types.end;
  }
  if (!isMark(tokens[next], "=")) return false;
  if (isMark(tokens[next + 1], "<")) return readTypes(scan, next + 2).isServer; // `<Server>app.get("io")`
  const isNew = isWord(tokens[next + 1], "new");
  const start = isNew || isWord(tokens[next + 1], "await") ? next + 2 : next + 1;
  const { last, calls, end, isLong } = readChain(scan, start);
  if (isWord(tokens[end], "as") && readTypes(scan, end + 1).isServer) return true;
  const named = tokens[calls[0] ?? start];
  if (isLong === true || (isNew && named !== undefined && isServerType(scan, named.text))) return true;
  const root = tokens[start];
  const ofLibrary = root?.kind === "word" && (isLibrary(scan, root.text) || SERVER_NAME.test(root.text) || (root.text === "require" && tokens[start + 2]?.text === LIBRARY));
  return last === "of" || SERVER_NAME.test(last) || (ofLibrary && (root.text === "require" || calls.some((c) => c === start || MAKES.has(tokens[c]!.text))));
}

const isServer = once((scan, name) => SERVER_NAME.test(name) || wordsOf(scan, name).some((i) => isServerAt(scan, i)));

/** Whether what the start point waits for passes the `.use(` of the variable it is registered on. Always so for what is no socket event. */
export function passesUse(path: string, lines: string[], locator: string, receiver: string): boolean {
  const event = /^socket:(.*)$/s.exec(locator)?.[1];
  if (event === undefined || CONNECTIONS.has(event)) return true;
  if (OWN_EVENTS.has(event)) return false;
  const scan = scanJs(path, lines);
  return scan !== null && !isServer(scan, receiver.split(".").pop()!);
}
