/* Convenience wrapper for the CLI-only database installer.
 *
 * Preferred direct command:
 *   php backend/php/install/install.php --yes
 *
 * This wrapper keeps a short scripts/ entry point:
 *   node scripts/install.js --yes
 *
 * It never connects to the database itself. All safety checks stay in PHP.
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const installer = join(root, "backend", "php", "install", "install.php");
const php = process.env.PHP_BINARY || "php";
const args = process.argv.slice(2);

const result = spawnSync(php, [installer, ...args], { stdio: "inherit" });
if (result.error) {
  console.error("[jobcityjob] Could not start PHP. Set PHP_BINARY to your php.exe path.");
  process.exit(1);
}
process.exit(result.status ?? 1);
