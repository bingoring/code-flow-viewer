import { afterTypes, isMark, isWord, scanJs, type Scan } from "./codeScan";
import { wordsOf } from "./scopes";

// R347 (2-11, 2-12): which socket events pass the functions that `.use(` takes. Those of a socket run for each message that
// comes in from the client, those of a server or a namespace only when a client connects.

/** What a socket is told by socket.io or by itself: no message comes in. */
const OWN_EVENTS = new Set(["disconnect", "disconnecting", "error", "newListener", "removeListener"]);
/** What a server tells when a client connects. */
const CONNECTIONS = new Set(["connection", "connect"]);
const LISTENS = new Set(["on", "once", "addListener"]);
const SERVER_TYPES = ["Server", "Namespace"];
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

/** Whether a name of the file stands for the class of a server: `Server`, or `Hub` with `import { Server as Hub }` or `{ Server: Hub } = require(`. */
const isServerType = once((scan, name) => {
  const { tokens } = scan;
  const isRenamed = (i: number): boolean => (isWord(tokens[i - 1], "as") || isMark(tokens[i - 1], ":")) && SERVER_TYPES.some((t) => isWord(tokens[i - 2], t));
  return SERVER_TYPES.includes(name) || wordsOf(scan, name).some(isRenamed);
});

/** The last name of `a.b(c)?.d<E>(f)[0]` at `i`, the index of each name that is called, and the index after all of it. */
function readChain({ tokens, pair }: Scan, i: number): { last: string; calls: number[]; end: number } {
  const calls: number[] = [];
  let last = i;
  let end = i + 1;
  for (;;) {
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

/** Whether one of the types at `i` is that of a server (`null | socketio.Server<A>`), and the index after them. */
function readTypes(scan: Scan, i: number): { isServer: boolean; end: number } {
  let isServer = false;
  let end = i - 1;
  do {
    const type = readChain(scan, end + 1);
    isServer ||= isServerType(scan, type.last);
    end = afterTypes(scan.tokens, type.end);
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
  if (readChain(scan, i).calls.some(connects)) return true;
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
  const { last, calls, end } = readChain(scan, start);
  if (isWord(tokens[end], "as") && readTypes(scan, end + 1).isServer) return true;
  if (isNew && isServerType(scan, tokens[calls[0] ?? start]!.text)) return true;
  return last === "of" || SERVER_NAME.test(last) || (isWord(tokens[start], "require") && tokens[start + 2]?.text === "socket.io");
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
