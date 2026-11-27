// Removes test files from bundled dependencies before `npm pack`. They are not
// needed at runtime and OpenClaw's install scan cannot parse some of them.
import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

const roots = ["node_modules/@xmpp", "node_modules/ltx", "node_modules/saslmechanisms"];
let removed = 0;
function walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    const path = join(dir, name);
    const isDir = statSync(path).isDirectory();
    if ((isDir && (name === "test" || name === "__tests__")) || (!isDir && /(^test\.js$|\.test\.js$)/.test(name))) {
      rmSync(path, { recursive: true, force: true });
      removed += 1;
    } else if (isDir && name !== "node_modules") {
      walk(path);
    }
  }
}
for (const root of roots) walk(root);
console.log(`pruned ${removed} test files from bundled dependencies`);
