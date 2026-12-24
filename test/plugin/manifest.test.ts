import { it, expect } from "vitest";
import { readFileSync, statSync } from "node:fs";

const json = (p: string) => JSON.parse(readFileSync(p, "utf8"));
it("keeps plugin files consistent (R36, R39)", () => {
  expect(json("plugin/.claude-plugin/plugin.json")).toMatchObject({ name: "code-flow-viewer", version: json("package.json").version });
  expect(json(".claude-plugin/marketplace.json").plugins[0]).toMatchObject({ name: "code-flow-viewer", source: "./plugin" });
  const hook = json("plugin/hooks/hooks.json").hooks.SessionStart[0];
  expect(hook.matcher).toBe("startup");
  expect(hook.hooks[0]).toMatchObject({ type: "command", async: true, timeout: 30, command: '"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"' });
  for (const cmd of ["open", "stop"]) {
    const md = readFileSync(`plugin/skills/${cmd}/SKILL.md`, "utf8");
    expect(md).toContain("disable-model-invocation: true");
    expect(md).toContain("allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/bin/cfv:*)");
    // R385: a command that ends with another code than 0 stops the whole skill, and its message is not passed on.
    expect(md).toMatch(new RegExp(`^!\`"\\$\\{CLAUDE_PLUGIN_ROOT\\}/bin/cfv" ${cmd} \\|\\| true\`$`, "m"));
  }
  for (const f of ["plugin/bin/cfv", "plugin/hooks/session-start.sh"]) expect(statSync(f).mode & 0o111).not.toBe(0);
});
