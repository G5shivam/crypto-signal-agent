// Loads ../.env into process.env (no dotenv dependency). Real env vars win.
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

export function loadEnv(file = resolve(dirname(fileURLToPath(import.meta.url)), "../.env")) {
  let text;
  try { text = readFileSync(file, "utf8"); } catch { return; }
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    // Strip trailing " # comment" and optional surrounding quotes
    const val = trimmed.slice(eq + 1).replace(/\s+#.*$/, "").trim().replace(/^(["'])(.*)\1$/, "$2");
    if (!process.env[key]) process.env[key] = val;
  }
}
