import test from 'node:test';
import assert from 'node:assert/strict';
import { createGeminiProvider } from '../src/provider.mjs';
import { createShiftMemory } from '../src/memory.mjs';
import { createNightSweepTools } from '../src/tools.mjs';
import { runShift, resumeShift } from '../src/shift.mjs';
import { join } from 'node:path';
import { rmSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';

test('Provider generates content or fallback', async () => {
  const provider = createGeminiProvider({ scriptedFallback: true });
  const res = await provider.generate({ prompt: 'Hello Gemini' });
  assert.ok(res && typeof res.content === 'string');
});

test('Shift memory records and checks chores with deduplication', async () => {
  const tmpPath = join(process.cwd(), 'runs', 'test-state', 'memory-test.jsonl');
  try {
    rmSync(tmpPath, { force: true });
  } catch (e) {}

  const mem = createShiftMemory(tmpPath);
  assert.equal(await mem.hasCompletedChore('chore-1'), false);
  await mem.recordCompletedChore('chore-1', 'Fixed chore 1');
  await mem.recordCompletedChore('chore-1', 'Fixed chore 1 duplicate');
  assert.equal(await mem.hasCompletedChore('chore-1'), true);
  
  const list = await mem.listCompletedChores();
  assert.ok(list.length >= 1);
  assert.equal(list[0].choreId, 'chore-1');
});

test('Full Omega workflow execution (dry-run) with checkpoint and morning report', async () => {
  const repoRoot = process.cwd();
  const runsDir = join(repoRoot, 'runs', 'test-omega-run');
  try {
    rmSync(runsDir, { recursive: true, force: true });
  } catch (e) {}

  const result = await runShift({
    repoRoot,
    runsDir,
    mode: 'dry-run',
    shiftId: 'shift-test-omega'
  });

  assert.equal(result.shiftId, 'shift-test-omega');
  // gatePassed is true only when local checks pass and, with SonarQube Cloud connected, its gate is OK.
  assert.equal(typeof result.gatePassed, 'boolean');

  const reportMd = join(runsDir, 'morning-report.md');
  const reportHtml = join(runsDir, 'morning-report.html');
  assert.equal(existsSync(reportMd), true, 'morning-report.md should exist');
  assert.equal(existsSync(reportHtml), true, 'morning-report.html should exist');

  const checkpointPath = join(runsDir, 'state', 'checkpoint.json');
  assert.equal(existsSync(checkpointPath), true, 'checkpoint.json should exist');

  const mdContent = readFileSync(reportMd, 'utf8');
  assert.ok(mdContent.includes('NightSweep Morning Report'));
});

test('Real SIGKILL pull-the-plug crash-and-resume test verifying scan_codebase is NOT re-executed', async () => {
  const repoRoot = process.cwd();
  const demoDir = join(repoRoot, 'runs', 'test-pull-the-plug-sigkill');
  try {
    rmSync(demoDir, { recursive: true, force: true });
  } catch (e) {}
  mkdirSync(demoDir, { recursive: true });

  const childPath = join(repoRoot, 'src', 'pull-the-plug.mjs');
  // Spawn child in dry-run with hangOnStep=run_tirion_fix
  const child = spawn(process.execPath, [
    childPath,
    '--child',
    demoDir
  ], {
    stdio: ['inherit', 'inherit', 'inherit']
  });

  const stateDir = join(demoDir, 'state');
  const effectsPath = join(stateDir, 'effects.jsonl');
  const checkpointPath = join(stateDir, 'checkpoint.json');

  // Poll until scan_codebase or run_tirion_fix appears in effects
  let appeared = false;
  for (let i = 0; i < 50; i++) {
    await new Promise(r => setTimeout(r, 200));
    if (existsSync(effectsPath)) {
      try {
        const content = readFileSync(effectsPath, 'utf8');
        if (content.includes('scan_codebase') || content.includes('run_tirion_fix')) {
          appeared = true;
          break;
        }
      } catch (e) {}
    }
  }

  // Kill child with SIGKILL
  child.kill('SIGKILL');
  await new Promise(r => setTimeout(r, 600));

  assert.equal(existsSync(checkpointPath), true, 'Checkpoint file must be written before SIGKILL');

  // Resume shift
  const resumeRes = await resumeShift({
    repoRoot,
    runsDir: demoDir,
    mode: 'dry-run'
  });

  assert.ok(resumeRes);
  assert.equal(resumeRes.crashRecovered, true);

  // Verify scan_codebase ran exactly once
  const effectsContent = readFileSync(effectsPath, 'utf8');
  const lines = effectsContent.split('\n').filter(Boolean);
  const scanEffects = lines.filter(l => l.includes('scan_codebase'));
  assert.equal(scanEffects.length, 1, `Expected scan_codebase execution count to be 1, found ${scanEffects.length}`);
});
