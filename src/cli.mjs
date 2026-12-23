import { runShift, resumeShift, readSavedCheckpoint, checkpointFilePath, appendShiftLog } from "./shift.mjs";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const command = args[0] || "once";

function parseIntervalMinutes() {
  const minIdx = args.indexOf("--interval-minutes");
  if (minIdx !== -1 && args[minIdx + 1]) {
    return Number.parseFloat(args[minIdx + 1]);
  }
  const secIdx = args.indexOf("--interval-seconds");
  if (secIdx !== -1 && args[secIdx + 1]) {
    return Number.parseFloat(args[secIdx + 1]) / 60;
  }
  const envVal = process.env.NIGHTSWEEP_INTERVAL_MINUTES;
  if (envVal) {
    return Number.parseFloat(envVal);
  }
  return 15;
}

function hasIncompleteCheckpoint(runsDir) {
  const cpPath = checkpointFilePath(runsDir);
  if (!existsSync(cpPath)) return false;
  try {
    const saved = readSavedCheckpoint(runsDir);
    const cp = saved?.checkpoint;
    if (!cp) return false;
    return cp.phase !== "completed" && Array.isArray(cp.nextNodeIds) && cp.nextNodeIds.length > 0;
  } catch {
    return false;
  }
}

async function runOrResume(repoRoot, runsDir) {
  if (hasIncompleteCheckpoint(runsDir)) {
    console.log("Found incomplete checkpoint on disk; resuming interrupted shift...");
    return resumeShift({ repoRoot, runsDir, mode: "live" });
  }
  return runShift({ repoRoot, runsDir, mode: "live" });
}

async function main() {
  const repoRoot = process.cwd();
  const runsDir = join(repoRoot, "runs");

  if (command === "once") {
    console.log("Running NightSweep shift (once)...");
    const result = await runOrResume(repoRoot, runsDir);
    console.log("Shift completed:", {
      shiftId: result.shiftId,
      status: result.status,
      findingsCount: result.findingsCount,
      fixedChoreId: result.fixedChoreId,
      gatePassed: result.gatePassed,
      crashRecovered: result.crashRecovered
    });
  } else if (command === "daemon") {
    const intervalMinutes = parseIntervalMinutes();
    console.log(`Starting NightSweep unattended daemon (interval: ${intervalMinutes} minutes)...`);
    const noteIdx = args.indexOf("--note");
    const note = noteIdx !== -1 && args[noteIdx + 1] ? args[noteIdx + 1] : "daemon started";
    appendShiftLog(runsDir, "info", "system", `${note} (pid ${process.pid}, interval ${intervalMinutes} min)`, { pid: process.pid });

    let running = true;
    const shutdown = () => {
      console.log("\nReceived shutdown signal. Exiting daemon cleanly...");
      running = false;
      process.exit(0);
    };

    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);

    while (running) {
      try {
        console.log(`[Daemon] Starting shift cycle at ${new Date().toISOString()}`);
        const res = await runOrResume(repoRoot, runsDir);
        console.log("[Daemon] Shift cycle completed:", {
          shiftId: res.shiftId,
          status: res.status,
          findingsCount: res.findingsCount,
          fixedChoreId: res.fixedChoreId,
          gatePassed: res.gatePassed,
          crashRecovered: res.crashRecovered
        });
      } catch (err) {
        console.error("[Daemon] Error during shift cycle (caught without crashing):", err);
      }

      if (!running) break;

      console.log(`[Daemon] Waiting ${intervalMinutes} minutes until next cycle...`);
      await new Promise((r) => setTimeout(r, intervalMinutes * 60 * 1000));
    }
  } else if (command === "report") {
    const reportPath = join(runsDir, "morning-report.md");
    if (existsSync(reportPath)) {
      console.log(readFileSync(reportPath, "utf8"));
    } else {
      console.log("No morning report found yet. Run 'npm run shift:once' first.");
    }
  } else {
    console.log(`Unknown command: ${command}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("CLI execution error:", err);
  process.exit(1);
});
