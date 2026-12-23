import { isMark, isWord, scanJs, type Scan } from "./codeScan";
import { wordsOf } from "./scopes";

// R335 (2-11, 2-12): which socket events pass the functions that `.use(` takes. Those of a socket run for each message that
// comes in from the client, those of a server or a namespace only when a client connects.

/** What socket.io tells a socket itself: no message comes in. */
const OWN_EVENTS = new Set(["disconnect", "disconnecting", "error"]);
/** What a server tells when a client connects. */
const CONNECTIONS = new Set(["connection", "connect"]);
const SERVER_TYPES = new Set(["Server", "Namespace"]);
/** `io`, `socketio`, `socketIO`: the usual name of a server, and of the function that makes one. */
const SERVER_NAME = /^(?:socket_?)?io$/i;

/** The last word of the name at `i` (`socketio.Server`), and the index after it. */
function lastWord({ tokens }: Scan, i: number): { word: string; end: number } {
  while (isMark(tokens[i + 1], ".") && isWord(tokens[i + 2])) i += 2;
  return { word: isWord(tokens[i]) ? tokens[i]!.text : "", end: i + 1 };
}

/** Whether the name at `i` tells there that it is a server: `io.on("connection"`, `io: Server`, `io = new Server(`, `admin = io.of(`. */
function isServerAt(scan: Scan, i: number): boolean {
  const { tokens } = scan;
  if (isMark(tokens[i + 1], ".") && isWord(tokens[i + 2], "on") && isMark(tokens[i + 3], "(")) return tokens[i + 4]?.kind === "string" && CONNECTIONS.has(tokens[i + 4]!.text);
  let next = isMark(tokens[i + 1], "?") || isMark(tokens[i + 1], "!") ? i + 2 : i + 1;
  if (isMark(tokens[next], ":")) {
    const type = lastWord(scan, next + 1);
    if (SERVER_TYPES.has(type.word)) return true;
    next = type.end;
  }
  if (!isMark(tokens[next], "=")) return false;
  const isNew = isWord(tokens[next + 1], "new");
  const { word, end } = lastWord(scan, isNew ? next + 2 : next + 1);
  if (isNew) return SERVER_TYPES.has(word);
  return word === "of" || SERVER_NAME.test(word) || (word === "require" && tokens[end + 1]?.text === "socket.io");
}

/** Whether what the start point waits for passes the `.use(` of the variable it is registered on. Always so for what is no socket event. */
export function passesUse(path: string, lines: string[], locator: string, receiver: string): boolean {
  const event = /^socket:(.*)$/s.exec(locator)?.[1];
  if (event === undefined || CONNECTIONS.has(event)) return true;
  if (OWN_EVENTS.has(event)) return false;
  const scan = scanJs(path, lines);
  const name = receiver.split(".").pop()!;
  return scan !== null && !SERVER_NAME.test(name) && !wordsOf(scan, name).some((i) => isServerAt(scan, i));
}
