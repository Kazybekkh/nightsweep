import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import { resumeShift, runShift } from './shift.mjs';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);

async function runPullThePlugDemo() {
  const args = process.argv.slice(2);
  const childIndex = args.indexOf('--child');

  if (childIndex !== -1 && args[childIndex + 1]) {
    const childRunsDir = args[childIndex + 1];
    console.log(`[Child Process] Starting child shift with hangOnStep=run_tirion_fix in ${childRunsDir}...`);
    try {
      await runShift({
        runsDir: childRunsDir,
        mode: 'dry-run',
        hangOnStep: 'run_tirion_fix'
      });
    } catch (err) {
      console.error('[Child Process] Error:', err);
    }
    return;
  }

  console.log('=== Starting Real SIGKILL Pull-the-Plug Crash-and-Resume Demo ===');
  const repoRoot = process.cwd();
  const demoDir = join(repoRoot, 'runs', 'pull-the-plug-demo');

  // Clean demoDir
  const { rmSync } = await import('node:fs');
  try {
    rmSync(demoDir, { recursive: true, force: true });
  } catch (err) {}
  mkdirSync(demoDir, { recursive: true });

  console.log('Step 1: Spawning child process in dry-run mode with hangOnStep=run_tirion_fix...');
  const child = spawn(process.execPath, [
    __filename,
    '--child',
    demoDir
  ], {
    stdio: ['inherit', 'inherit', 'inherit', 'ipc']
  });

  const stateDir = join(demoDir, 'state');
  const effectsPath = join(stateDir, 'effects.jsonl');
  const checkpointPath = join(stateDir, 'checkpoint.json');

  console.log('Step 2: Polling effects.jsonl until run_tirion_fix starts...');
  let started = false;
  for (let i = 0; i < 40; i++) {
    await new Promise(r => setTimeout(r, 250));
    if (existsSync(effectsPath)) {
      try {
        const content = readFileSync(effectsPath, 'utf8');
        if (content.includes('run_tirion_fix')) {
          started = true;
          break;
        }
      } catch (e) {}
    }
  }

  if (!started) {
    console.warn('Warning: run_tirion_fix effect not detected in time, proceeding to SIGKILL test anyway.');
  }

  console.log('Step 3: Pulling the plug! Sending SIGKILL to child process...');
  child.kill('SIGKILL');

  // Wait for child exit
  await new Promise(r => setTimeout(r, 500));

  console.log('Step 4: Verifying saved checkpoint.json exists...');
  if (!existsSync(checkpointPath)) {
    throw new Error('Checkpoint file was not saved before SIGKILL!');
  }
  console.log('Checkpoint successfully found at:', checkpointPath);

  console.log('Step 5: Resuming shift via resumeShift()...');
  const resumeResult = await resumeShift({
    repoRoot,
    runsDir: demoDir,
    mode: 'dry-run'
  });
  console.log('Resumed shift result:', resumeResult);

  console.log('Step 6: Verifying scan_codebase ran ONLY ONCE (effects count check)...');
  const effectsContent = readFileSync(effectsPath, 'utf8');
  const lines = effectsContent.split('\n').filter(Boolean);
  const scanEffects = lines.filter(l => l.includes('scan_codebase'));
  console.log(`Total scan_codebase execution count in effects: ${scanEffects.length}`);

  if (scanEffects.length !== 1) {
    throw new Error(`Expected scan_codebase to execute exactly 1 time, but found ${scanEffects.length} times!`);
  }

  console.log('=== Pull-the-Plug Crash-and-Resume Test PASSED Successfully ===');
}

runPullThePlugDemo().catch(err => {
  console.error('Pull-the-plug demo error:', err);
  process.exit(1);
});
