import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";

/**
 * Makes `link` a link to `target` that passes through folders inside `copy` whose real path is over 4,096 characters, the
 * longest path on Linux (1,024 on macOS). The system still opens the link, but realpath fails with ENAMETOOLONG.
 */
export function linkThroughLongPath(copy: string, link: string, target: string): void {
  const part = `${"a".repeat(240)}/${"b".repeat(240)}`;
  let at = copy;
  // Each folder has a short link to a long folder below it, so no path that is used here is long itself.
  for (let i = 0; i < 9; i++) {
    mkdirSync(join(at, part), { recursive: true });
    symlinkSync(part, join(at, "l"));
    at = join(at, "l");
  }
  symlinkSync(target, join(at, "out"));
  symlinkSync(join(at, "out"), link);
}
