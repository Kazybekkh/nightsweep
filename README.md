# NightSweep

Autonomous overnight code-hygiene and test-gap agent crew built with **Tirion** (Sonar's coding agent) and running on **Omega** (Future AGI's crash-safe agent framework).

Built for the **Night Shift** hackathon by WeMakeDevs.

## The Boring Chore

Every engineering team accumulates small code-hygiene chores nobody wants to do during the day: missing edge-case unit tests, duplicate-ID validation gaps, inconsistent input guards, and static quality smells.

NightSweep runs a small team of AI agents overnight on a target codebase (`sample-app/`, a Node.js invoice and ledger utility library) to find these gaps, delegate targeted code edits to **Tirion**, verify every change with unit tests and **SonarQube** quality checks, and leave a concise, honest **Morning Report** waiting for you.

## How Tirion and Omega Work Together

NightSweep uses the strongest integration pattern between both tools:

1. **Built with Tirion**: The sample application (`sample-app/`) and core agent modules (`src/`) were scaffolded and implemented using `tirion --prompt`.
2. **Orchestrated on Omega**: Every shift runs as a crash-safe `AgentWorkflowRunner` workflow (`@future-agi/omega-core`) with durable memory (`@future-agi/omega-memory` `FileMemoryStore`) and atomic disk checkpointing after every superstep.
3. **Omega delegates code changes to Tirion**: During each shift, the Omega workflow invokes `tirion --prompt` through the `run_tirion_fix` tool step to perform the actual code edit.
4. **Quality gate and merge rule**: Tirion makes each change on the local review branch `nightsweep/review`. The `verify_quality_gate` step checks that branch with the unit tests and hygiene rules, then decides:
   - SonarQube Cloud connected: the project is public, so the gate reads `https://sonarcloud.io/api/qualitygates/project_status?projectKey=Kazybekkh_nightsweep` without a token. The branch is merged into `main` only if the local checks pass and that status is `OK`. A status of `NONE` (not computed yet), `ERROR`, or `OK` reported for an older `main` commit than the local `main` does not count as OK.
   - SonarQube Cloud not connected: the change stays on `nightsweep/review` and is not merged into `main`. The log and morning report say SonarQube Cloud is not connected. Set `NIGHTSWEEP_ALLOW_MERGE_WITHOUT_SONAR=1` to merge on local checks only; the report still says SonarQube Cloud was not connected.

The chore list lives in `chores/queue.json` and is read at the start of every shift, so chores can be added while the daemon runs.

## Agent Crew Architecture

```
input
  -> scan_codebase (Omega toolStep: scans sample-app/ and filters out completed chores in FileMemoryStore)
  -> scout_triage (Omega agentStep: Scout Agent triages findings and plans the next safe fix)
  -> run_tirion_fix (Omega toolStep: hands the code change to Tirion CLI via `tirion --prompt`)
  -> verify_quality_gate (Omega toolStep: runs node --test, static hygiene checks, and SonarQube Cloud gate)
  -> morning_briefing (Omega agentStep: Morning Briefing Agent writes an honest handover summary)
  -> write_morning_report (Omega toolStep: writes runs/morning-report.md and runs/morning-report.html)
  -> final (outputStep)
```

After every superstep, Omega emits `workflow.checkpointed`, which NightSweep writes atomically (`.tmp` + `renameSync`) to `runs/state/checkpoint.json` and logs to `runs/state/checkpoints.jsonl`. If the process is killed with `SIGKILL` mid-shift, restarting resumes from `checkpoint.nextNodeIds` without repeating finished steps.

## Setup

### Requirements

- Node.js 22.18+ (tested on Node.js 24)
- Tirion CLI installed:
  ```bash
  curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh
  ```
- A model provider API key configured in Tirion and in your environment (for example `GOOGLE_API_KEY` for Google Gemini).

### Install

```bash
git clone https://github.com/Kazybekkh/nightsweep.git
cd nightsweep
npm install
cp .env.example .env
```

Configure Tirion to read `GOOGLE_API_KEY` from the environment in `~/.tirion/config/user-settings.toml`:

```toml
[provider_profiles.google.authentication.primary]
source = "environment"
name = "GOOGLE_API_KEY"
```

## Running NightSweep

### 1. Run tests (including real SIGKILL pull-the-plug test)

```bash
NIGHTSWEEP_OFFLINE=1 npm test
```

### 2. Run the Pull-the-Plug crash-and-resume demo

```bash
npm run demo:pull-the-plug
```

This spawns a real child process running the Omega workflow, waits until `scan_codebase` and `scout_triage` finish and `run_tirion_fix` begins, sends `SIGKILL` to the child, reads the saved Omega checkpoint on disk, resumes via `runner.resume(...)`, and verifies `scan_codebase` ran exactly once.

### 3. Run one live shift (Omega + Tirion)

```bash
npm run shift:once
```

### 4. Run the unattended overnight daemon

```bash
npm run shift:daemon
# or custom interval:
node src/cli.mjs daemon --interval-minutes 15
```

All shift activity is appended with UTC timestamps to `runs/night-shift.log` and `runs/night-shift.jsonl`, and the latest handover is saved to `runs/morning-report.md` and `runs/morning-report.html`.

### 5. View the latest Morning Report

```bash
npm run report
```

## Repository Layout

- `src/shift.mjs` - Omega `AgentWorkflowRunner` workflow, Scout & Morning Briefing agents, atomic checkpointing, and `resumeShift`
- `src/tools.mjs` - Omega tools (`scan_codebase`, `run_tirion_fix`, `verify_quality_gate`, `write_morning_report`)
- `src/provider.mjs` - Gemini REST provider adapter for Omega with deterministic offline fallback
- `src/memory.mjs` - Persistent chore memory backed by `@future-agi/omega-memory` `FileMemoryStore`
- `src/cli.mjs` - CLI for `once`, `daemon`, and `report`
- `src/pull-the-plug.mjs` - Standalone `SIGKILL` crash-and-resume verification script
- `sample-app/` - Target Node.js invoice and ledger library swept by the overnight crew
- `chores/queue.json` - Queue of hygiene and test-gap chores, re-read every shift
- `runs/` - Timestamped shift logs (`night-shift.log`, `night-shift.jsonl`), morning reports, and checkpoint state
- `test/nightsweep.test.mjs` - Automated test suite

## Tools Used

- **Tirion** (Sonar) - primary coding agent used to scaffold and build `sample-app/`, `src/`, and tests, and invoked at runtime by the Mechanic tool step
- **Omega** (Future AGI) - `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`
- **Grok Bot** - an AI assistant used besides Tirion. It planned the project, wrote the review-branch merge gate, the chore queue, the live pull-the-plug mode and the demo recording scripts, debugged the Omega provider registration, fixed SonarQube code smells, and handled git setup. Tirion wrote the sample app and the first version of the agent code, and Tirion makes every code change the overnight agents propose.

## SonarQube Cloud

Project: https://sonarcloud.io/project/overview?id=Kazybekkh_nightsweep (organization `kazybekkh`, Automatic Analysis on `main`).

## License

MIT. See `LICENSE`.

The pull-the-plug demo runs in dry-run mode by default. `node src/pull-the-plug.mjs --live` runs it in live mode, where the resumed Tirion step calls the real Tirion CLI.
