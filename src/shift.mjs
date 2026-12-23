import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  defineWorkflow,
  inputStep,
  outputStep,
  toolStep
} from "@future-agi/omega-core";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createGeminiProvider } from "./provider.mjs";
import { createShiftMemory } from "./memory.mjs";
import { createNightSweepTools } from "./tools.mjs";

export function appendShiftLog(runsDir, level, agent, message, meta = {}) {
  mkdirSync(runsDir, { recursive: true });
  const timestamp = new Date().toISOString();
  const shortTime = timestamp.slice(11, 19) + " UTC";
  const line = `[${timestamp}] [${shortTime}] [${level.toUpperCase()}] [${agent}] ${message}
`;
  appendFileSync(join(runsDir, "night-shift.log"), line, "utf8");
  appendFileSync(
    join(runsDir, "night-shift.jsonl"),
    JSON.stringify({ timestamp, level, agent, message, ...meta }) + "\n",
    "utf8"
  );
}

export function scoutSpec(provider) {
  return {
    id: "scout-agent",
    name: "Scout Agent",
    instructions:
      "You are the NightSweep Scout Agent. Given codebase scan findings, write a concise 2-sentence triage plan for the selected chore. Be direct and never use em dashes.",
    model: provider.id,
    tools: []
  };
}

export function briefingSpec(provider) {
  return {
    id: "briefing-agent",
    name: "Morning Briefing Agent",
    instructions:
      "You are the NightSweep Morning Briefing Agent. Write a clear, honest 3-sentence morning handover summarizing what the overnight crew scanned, fixed with Tirion, and verified with the quality gate. Mention any skipped items or failures honestly. Never use em dashes.",
    model: provider.id,
    tools: []
  };
}

export function createShiftWorkflow(provider) {
  return defineWorkflow({
    id: "nightsweep-shift",
    name: "NightSweep Overnight Shift",
    steps: [
      inputStep(),
      toolStep("scan_codebase", "scan_codebase", { arguments: {} }),
      agentStep("scout_triage", scoutSpec(provider), {
        input:
          "Triage {{nodes.scan_codebase.content.pendingCount}} findings across {{nodes.scan_codebase.content.scannedFiles}} files. " +
          "Selected chore: {{nodes.scan_codebase.content.nextChoreId}} ({{nodes.scan_codebase.content.nextChoreTitle}}) in {{nodes.scan_codebase.content.nextChoreTargetFile}}."
      }),
      toolStep("run_tirion_fix", "run_tirion_fix", {
        arguments: {
          choreId: "{{nodes.scan_codebase.content.nextChoreId}}",
          title: "{{nodes.scan_codebase.content.nextChoreTitle}}",
          targetFile: "{{nodes.scan_codebase.content.nextChoreTargetFile}}",
          instructions: "{{nodes.scan_codebase.content.nextChoreInstructions}}"
        }
      }),
      toolStep("verify_quality_gate", "verify_quality_gate", {
        arguments: {
          choreId: "{{nodes.run_tirion_fix.content.choreId}}",
          branch: "{{nodes.run_tirion_fix.content.branch}}",
          applied: "{{nodes.run_tirion_fix.content.applied}}"
        }
      }),
      agentStep("morning_briefing", briefingSpec(provider), {
        input:
          "Write an honest 3-sentence morning handover for shift {{input.shiftId}}. " +
          "Chore: {{nodes.run_tirion_fix.content.choreId}} (applied={{nodes.run_tirion_fix.content.applied}}). " +
          "Overall gate passed={{nodes.verify_quality_gate.content.passed}} (tests={{nodes.verify_quality_gate.content.testsPassed}}). SonarQube Cloud status={{nodes.verify_quality_gate.content.sonarStatus}}. Merge decision: {{nodes.verify_quality_gate.content.mergeDecision}}. Local checks (tests and hygiene) passed={{nodes.verify_quality_gate.content.localChecksPassed}}. Be honest and do not confuse local checks with the SonarQube status. If SonarQube Cloud is NOT_CONNECTED, say it was not checked. " +
          "Crash recovered={{input.crashRecovered}}."
      }),
      toolStep("write_morning_report", "write_morning_report", {
        arguments: {
          shiftId: "{{input.shiftId}}",
          summary: "{{nodes.morning_briefing.content}}",
          findingsCount: "{{nodes.scan_codebase.content.pendingCount}}",
          fixedChoreId: "{{nodes.run_tirion_fix.content.choreId}}",
          gatePassed: "{{nodes.verify_quality_gate.content.passed}}",
          crashRecovered: "{{input.crashRecovered}}",
          sonarStatus: "{{nodes.verify_quality_gate.content.sonarStatus}}",
          mergeDecision: "{{nodes.verify_quality_gate.content.mergeDecision}}",
          localChecksPassed: "{{nodes.verify_quality_gate.content.localChecksPassed}}"
        }
      }),
      outputStep("final", { inputFrom: "nodes.morning_briefing.content" })
    ]
  }).workflow;
}

export function checkpointFilePath(runsDir) {
  return join(runsDir, "state", "checkpoint.json");
}

export function readSavedCheckpoint(runsDir) {
  return JSON.parse(readFileSync(checkpointFilePath(runsDir), "utf8"));
}

export function createCheckpointSaver(runsDir) {
  const stateDir = join(runsDir, "state");
  mkdirSync(stateDir, { recursive: true });
  const cpPath = checkpointFilePath(runsDir);
  const historyPath = join(stateDir, "checkpoints.jsonl");

  return (event) => {
    if (event.kind !== "workflow.checkpointed") return;
    const payload = {
      savedAt: new Date().toISOString(),
      workflowRunId: event.workflowRunId,
      checkpoint: event.checkpoint
    };
    writeFileSync(`${cpPath}.tmp`, JSON.stringify(payload, null, 2), "utf8");
    renameSync(`${cpPath}.tmp`, cpPath);
    appendFileSync(
      historyPath,
      JSON.stringify({
        timestamp: payload.savedAt,
        workflowRunId: event.workflowRunId,
        phase: event.checkpoint.phase,
        superstep: event.checkpoint.superstep,
        completed: event.checkpoint.completedNodeIds,
        next: event.checkpoint.nextNodeIds
      }) + "\n",
      "utf8"
    );
  };
}

function buildRunner({ repoRoot, runsDir, mode, hangOnStep, modelName }) {
  const stateDir = join(runsDir, "state");
  mkdirSync(stateDir, { recursive: true });
  const memory = createShiftMemory(join(stateDir, "memory.jsonl"));
  const tools = createNightSweepTools({
    repoRoot,
    runsDir,
    memory,
    mode,
    hangOnStep,
    tirionModel: modelName
  });

  const toolRegistry = new ToolRegistry();
  for (const definition of tools) {
    toolRegistry.register(definition);
  }

  const provider = createGeminiProvider({ model: modelName });
  const providerRegistry = new ProviderRegistry();
  providerRegistry.register(provider);

  const runtime = new OmegaRuntime({
    tools: toolRegistry,
    providers: providerRegistry
  });

  const onEvent = createCheckpointSaver(runsDir);
  const runner = new AgentWorkflowRunner({
    runtime,
    agents: [scoutSpec(provider), briefingSpec(provider)],
    onEvent
  });

  return { runner, provider, memory };
}

function extractNodeContent(result, nodeId) {
  const step = result?.steps?.findLast((s) => s.nodeId === nodeId);
  return step?.output?.content ?? step?.output ?? result?.nodeOutputs?.[nodeId] ?? null;
}

export async function runShift({
  repoRoot = process.cwd(),
  runsDir = join(process.cwd(), "runs"),
  mode = "live",
  hangOnStep = null,
  shiftId = "shift-" + Date.now(),
  crashRecovered = false,
  modelName = process.env.TIRION_MODEL || "gemini-2.5-flash"
} = {}) {
  mkdirSync(runsDir, { recursive: true });
  const { runner, provider } = buildRunner({ repoRoot, runsDir, mode, hangOnStep, modelName });
  const workflow = createShiftWorkflow(provider);

  appendShiftLog(runsDir, "info", "orchestrator", `Starting shift ${shiftId} (mode=${mode})`, { shiftId, mode });

  const result = await runner.run(workflow, {
    input: { shiftId, crashRecovered }
  });

  const scan = extractNodeContent(result, "scan_codebase") || {};
  const fix = extractNodeContent(result, "run_tirion_fix") || {};
  const gate = extractNodeContent(result, "verify_quality_gate") || {};

  appendShiftLog(
    runsDir,
    gate.passed ? "info" : "warn",
    "gatekeeper",
    `Shift ${shiftId} finished: status=${result.status}, chore=${fix.choreId || "none"}, applied=${Boolean(fix.applied)}, gatePassed=${Boolean(gate.passed)}, sonar=${gate.sonarStatus || "NOT_CONNECTED"}, merged=${Boolean(gate.merged)}, decision=${gate.mergeDecision || "n/a"}`,
    { shiftId, status: result.status, choreId: fix.choreId || "none", gatePassed: Boolean(gate.passed) }
  );

  return {
    shiftId,
    status: result.status,
    findingsCount: Number(scan.pendingCount ?? 0),
    fixedChoreId: fix.applied ? fix.choreId : null,
    gatePassed: Boolean(gate.passed),
    crashRecovered,
    output: result.output,
    steps: result.steps
  };
}

export async function resumeShift({
  repoRoot = process.cwd(),
  runsDir = join(process.cwd(), "runs"),
  mode = "live",
  hangOnStep = null,
  modelName = process.env.TIRION_MODEL || "gemini-2.5-flash"
} = {}) {
  const saved = readSavedCheckpoint(runsDir);
  const checkpoint = saved.checkpoint;
  const shiftId = checkpoint?.state?.input?.shiftId || ("shift-" + Date.now());

  const { runner, provider } = buildRunner({ repoRoot, runsDir, mode, hangOnStep, modelName });
  const workflow = createShiftWorkflow(provider);

  appendShiftLog(
    runsDir,
    "warn",
    "system",
    `Resuming shift ${shiftId} from checkpoint superstep ${checkpoint.superstep} (next: ${(checkpoint.nextNodeIds || []).join(", ")})`,
    { shiftId, superstep: checkpoint.superstep, nextNodeIds: checkpoint.nextNodeIds }
  );

  const result = await runner.resume(
    workflow,
    { input: { ...(checkpoint?.state?.input || {}), shiftId, crashRecovered: true } },
    { checkpoint }
  );

  const scan = extractNodeContent(result, "scan_codebase") || {};
  const fix = extractNodeContent(result, "run_tirion_fix") || {};
  const gate = extractNodeContent(result, "verify_quality_gate") || {};

  appendShiftLog(
    runsDir,
    "info",
    "orchestrator",
    `Resumed shift ${shiftId} completed: status=${result.status}, chore=${fix.choreId || "none"}, gatePassed=${Boolean(gate.passed)}, sonar=${gate.sonarStatus || "NOT_CONNECTED"}, merged=${Boolean(gate.merged)}, decision=${gate.mergeDecision || "n/a"}`,
    { shiftId, status: result.status, choreId: fix.choreId || "none", gatePassed: Boolean(gate.passed) }
  );

  return {
    shiftId,
    status: result.status,
    findingsCount: Number(scan.pendingCount ?? 0),
    fixedChoreId: fix.applied ? fix.choreId : null,
    gatePassed: Boolean(gate.passed),
    crashRecovered: true,
    output: result.output,
    steps: result.steps,
    resumedFromSuperstep: checkpoint.superstep
  };
}
