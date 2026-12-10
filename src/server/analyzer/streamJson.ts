export const ALLOWED_TOOLS = ["Read", "Grep", "Glob", "StructuredOutput"];

export interface StreamMessage {
  type?: string;
  subtype?: string;
  [key: string]: unknown;
}

/** Parses one stdout line; non-JSON lines and non-objects give null (R29). */
export function parseStreamLine(line: string): StreamMessage | null {
  const text = line.trim();
  if (text === "") return null;
  try {
    const v: unknown = JSON.parse(text);
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as StreamMessage) : null;
  } catch {
    return null;
  }
}

/** Start check: the tool set must be exactly ALLOWED_TOOLS and no MCP server may be loaded (R28). */
export function checkInit(msg: StreamMessage): { ok: true } | { ok: false; detail: string } {
  const tools = Array.isArray(msg.tools) ? msg.tools.map(String) : [];
  const mcpKnown = Array.isArray(msg.mcp_servers);
  const mcp = Array.isArray(msg.mcp_servers) ? msg.mcp_servers.length : 0;
  const extra = tools.filter((t) => !ALLOWED_TOOLS.includes(t));
  const missing = ALLOWED_TOOLS.filter((t) => !tools.includes(t));
  if (extra.length === 0 && missing.length === 0 && mcpKnown && mcp === 0) return { ok: true };
  const parts: string[] = [];
  if (extra.length > 0) parts.push(`남는 도구: ${extra.join(", ")}`);
  if (missing.length > 0) parts.push(`빠진 도구: ${missing.join(", ")}`);
  if (!mcpKnown) parts.push("MCP 서버 목록 없음");
  else if (mcp > 0) parts.push(`MCP ${mcp}개`);
  return { ok: false, detail: parts.join(" / ") };
}

/** Counts tool_use blocks in an assistant message. */
export function countToolUses(msg: StreamMessage): number {
  if (msg.type !== "assistant") return 0;
  const message = msg.message as { content?: unknown } | undefined;
  const content = message?.content;
  if (!Array.isArray(content)) return 0;
  return content.filter((b) => b !== null && typeof b === "object" && (b as { type?: unknown }).type === "tool_use").length;
}
