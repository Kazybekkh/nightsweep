import { tool } from '@future-agi/omega-core';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { readdirSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';

function sonarLabel(status) {
  if (!status || status === 'NOT_CONNECTED') return 'not connected (not checked, not claimed as passed)';
  if (status === 'OK') return 'OK';
  if (status === 'OK_STALE') return 'OK on an older main commit (waiting for SonarQube Cloud to analyze the latest main)';
  if (status === 'NOT_COMPUTED') return 'not computed yet';
  return status;
}

function reviewWorktreePath(repoRoot) {
  return join(repoRoot, '.nightsweep-review');
}

function ensureReviewWorktree(repoRoot, branch, worktree) {
  if (existsSync(join(worktree, '.git'))) {
    const current = git(worktree, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    if (current !== branch) git(worktree, ['checkout', '-q', branch]);
    return;
  }
  try { git(repoRoot, ['worktree', 'prune']); } catch (e) {}
  const hasReview = git(repoRoot, ['branch', '--list', branch]).trim() !== '';
  if (hasReview) git(repoRoot, ['worktree', 'add', '-q', worktree, branch]);
  else git(repoRoot, ['worktree', 'add', '-q', '-b', branch, worktree, 'main']);
}

function git(cwd, args) {
  return execFileSync('/usr/bin/git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function listSourceFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(p));
    else if (/\.(m|c)?js$/.test(entry.name)) out.push(p);
  }
  return out;
}

function appendEffect(runsDir, toolName, input, output) {
  try {
    const stateDir = join(runsDir, 'state');
    mkdirSync(stateDir, { recursive: true });
    const record = {
      timestamp: new Date().toISOString(),
      tool: toolName,
      input,
      output
    };
    appendFileSync(join(stateDir, 'effects.jsonl'), JSON.stringify(record) + '\n', 'utf8');
  } catch (err) {}
}

export function createNightSweepTools({
  repoRoot,
  runsDir,
  memory,
  mode = 'live',
  hangOnStep = null,
  tirionModel = process.env.TIRION_MODEL || 'gemini-2.5-flash'
}) {
  const scanCodebaseTool = tool({
    name: 'scan_codebase',
    description: 'Scans sample-app codebase for code hygiene and test-gap opportunities.',
    async execute() {
      const scannedFiles = [
        'sample-app/src/invoice.js',
        'sample-app/src/ledger.js',
        'sample-app/src/validator.js',
        'sample-app/test/sample-app.test.mjs'
      ];

      let richFindings = [];
      const queuePath = join(repoRoot, 'chores', 'queue.json');
      if (existsSync(queuePath)) {
        richFindings = JSON.parse(readFileSync(queuePath, 'utf8'));
      }

      const pendingFindings = [];
      for (const f of richFindings) {
        const done = memory ? await memory.hasCompletedChore(f.choreId) : false;
        if (!done) {
          pendingFindings.push(f);
        }
      }

      const nextChore = pendingFindings.length > 0 ? pendingFindings[0] : {
        choreId: 'none',
        title: 'No pending chores',
        targetFile: 'sample-app/src/invoice.js',
        instructions: 'No code change needed'
      };

      const result = {
        scannedFiles,
        findings: pendingFindings,
        pendingCount: pendingFindings.length,
        nextChoreId: nextChore.choreId,
        nextChoreTitle: nextChore.title,
        nextChoreTargetFile: nextChore.targetFile,
        nextChoreInstructions: nextChore.instructions
      };

      appendEffect(runsDir, 'scan_codebase', {}, result);
      return result;
    }
  });

  const runTirionFixTool = tool({
    name: 'run_tirion_fix',
    description: 'Hands one chore to Tirion on a review branch. The change is merged into main only if the gate allows it.',
    async execute({ choreId, title, targetFile, instructions }) {
      const input = { choreId, title, targetFile, instructions };
      if (choreId === 'none' || !choreId) {
        const result = {
          choreId: 'none',
          applied: false,
          sessionId: null,
          exitCode: 0,
          branch: null,
          summary: 'No pending chores to fix'
        };
        appendEffect(runsDir, 'run_tirion_fix', input, result);
        return result;
      }

      if (hangOnStep === 'run_tirion_fix') {
        appendEffect(runsDir, 'run_tirion_fix', input, { hung: true, mode });
        await new Promise(() => setInterval(() => {}, 1000));
      }

      if (mode === 'dry-run') {
        if (memory) {
          await memory.recordCompletedChore(choreId, title);
        }
        const result = {
          choreId,
          applied: true,
          sessionId: 'dry-run-session-' + Date.now(),
          exitCode: 0,
          branch: null,
          summary: '[Dry-Run] Simulated fix for ' + title + ' on ' + targetFile
        };
        appendEffect(runsDir, 'run_tirion_fix', input, result);
        return result;
      }

      // Live mode. Work happens on a local review branch so main is only
      // changed by an explicit merge after the gate check.
      // The review branch is checked out in a separate git worktree, so the main
      // working tree (including the runs/ logs the daemon keeps writing) is never switched.
      const branch = 'nightsweep/review';
      const worktree = reviewWorktreePath(repoRoot);
      let sessionId = null;
      let exitCode = 1;
      let applied = false;
      let summary = '';
      let changedFiles = [];
      let baseCommit = null;

      try {
        ensureReviewWorktree(repoRoot, branch, worktree);
        const dirty = git(worktree, ['status', '--porcelain', '--', 'sample-app']).trim();
        if (dirty) {
          git(worktree, ['checkout', '-q', '--', 'sample-app']);
        }
        baseCommit = git(worktree, ['rev-parse', 'HEAD']).trim();

        const tirionBin = process.env.TIRION_BIN || join(process.env.HOME || '/root', '.local', 'bin', 'tirion');
        const prompt = 'Fix chore ' + choreId + ': ' + title + '. Target file: ' + targetFile + '. Instructions: ' + instructions +
          ' Only change files inside sample-app/. Run node --test sample-app/test/sample-app.test.mjs at the end and make sure it passes. Do not run git commit. Do not use em dashes.';
        const res = spawnSync(tirionBin, [
          '--build-provider-profile', 'google',
          '--build-base-model', tirionModel,
          '--prompt', prompt
        ], {
          cwd: worktree,
          timeout: 240000,
          encoding: 'utf8',
          env: process.env
        });
        exitCode = res.status !== null ? res.status : 1;
        const combined = ((res.stdout || '') + '\n' + (res.stderr || '')).trim();
        const sessMatch = combined.match(/sess_[a-zA-Z0-9]+/);
        if (sessMatch) sessionId = sessMatch[0];
        summary = combined.slice(-600) || ('Tirion finished ' + choreId);

        const changed = git(worktree, ['status', '--porcelain', '--', 'sample-app']).split('\n').filter(Boolean);
        changedFiles = changed.map((l) => l.slice(3).trim());
        const outside = git(worktree, ['status', '--porcelain']).split('\n').filter(Boolean)
          .map((l) => l.slice(3).trim())
          .filter((f) => !f.startsWith('sample-app/') && !f.startsWith('runs/') && f !== 'node_modules');

        if (exitCode === 0 && changedFiles.length > 0 && outside.length === 0) {
          git(worktree, ['add', '--', 'sample-app']);
          git(worktree, ['commit', '-q', '-m', 'NightSweep: ' + choreId + ' (' + title + ') via Tirion ' + (sessionId || '')]);
          applied = true;
        } else if (outside.length > 0) {
          summary = 'Tirion changed files outside sample-app/: ' + outside.join(', ') + '. Change discarded. ' + summary;
          git(worktree, ['checkout', '-q', '--', 'sample-app']);
        } else if (changedFiles.length === 0) {
          summary = 'Tirion made no changes to sample-app/. ' + summary;
        }
        if (memory && applied) {
          await memory.recordCompletedChore(choreId, title);
        } else if (memory) {
          await memory.recordCompletedChore(choreId, 'attempted, not applied: ' + title);
        }
      } catch (err) {
        exitCode = 1;
        applied = false;
        summary = 'Tirion step error for ' + choreId + ': ' + err.message;
        try { git(worktree, ['checkout', '-q', '--', 'sample-app']); } catch (e) {}
      }

      const result = { choreId, applied, sessionId, exitCode, branch, baseCommit, changedFiles, summary };
      appendEffect(runsDir, 'run_tirion_fix', input, result);
      return result;
    }
  });

  const verifyQualityGateTool = tool({
    name: 'verify_quality_gate',
    description: 'Checks the review branch with tests and hygiene rules, queries SonarQube Cloud when connected, and merges into main only when allowed.',
    async execute({ choreId, branch, applied }) {
      applied = applied === true || applied === 'true';
      if (branch === 'null' || branch === '' || branch === 'undefined') branch = null;
      const input = { choreId, branch, applied };
      const result = {
        choreId: choreId || 'none',
        branch: branch || null,
        testsPassed: false,
        hygienePassed: true,
        localChecksPassed: false,
        sonarConnected: false,
        sonarStatus: 'NOT_CONNECTED',
        sonarPassed: false,
        merged: false,
        mergeDecision: 'nothing to merge',
        passed: false,
        details: ''
      };

      // A previous cycle may have held commits on nightsweep/review because the
      // SonarQube status was not OK yet (for example OK_STALE while analysis lagged).
      // Later cycles must reconsider that held branch even if this cycle applied nothing,
      // so an OK gate on the latest main can still merge.
      let heldReview = false;
      if (mode !== 'dry-run') {
        try {
          const ahead = git(repoRoot, ['rev-list', '--count', 'main..nightsweep/review']).trim();
          heldReview = Number(ahead) > 0;
        } catch (e) {
          heldReview = false;
        }
      }
      if ((!branch || !applied || choreId === 'none') && !heldReview) {
        if (mode !== 'dry-run') {
          result.mergeDecision = 'nothing to merge';
          result.passed = false;
          appendEffect(runsDir, 'verify_quality_gate', input, result);
          return result;
        }
      }

      if (heldReview && !branch) branch = 'nightsweep/review';
      const useBranch = mode !== 'dry-run' && ((branch && applied) || heldReview);
      try {
        const checkRoot = useBranch ? reviewWorktreePath(repoRoot) : repoRoot;
        if (useBranch) ensureReviewWorktree(repoRoot, branch, checkRoot);

        const testRes = spawnSync(process.execPath, ['--test', 'sample-app/test/sample-app.test.mjs'], {
          cwd: checkRoot,
          encoding: 'utf8',
          timeout: 60000
        });
        result.testsPassed = testRes.status === 0;
        const testLines = (testRes.stdout || '').split('\n').filter((l) => /^. (tests|pass|fail) /.test(l));
        result.details += testLines.join('; ');

        for (const file of listSourceFiles(join(checkRoot, 'sample-app', 'src'))) {
          const content = readFileSync(file, 'utf8');
          if (/\beval\s*\(/.test(content) || content.split('\n').some((line) => line.trimStart().startsWith('var ')) || /console\.log\(/.test(content) || /\bdebugger\b/.test(content)) {
            result.hygienePassed = false;
            result.details += '; hygiene issue in ' + file;
          }
        }
        result.localChecksPassed = result.testsPassed && result.hygienePassed;

        // SonarQube Cloud. Only a real OK from the API counts as a Sonar pass.
        // The project is public, so the quality gate status can be read without a token.
        const key = process.env.SONAR_PROJECT_KEY || 'Kazybekkh_nightsweep';
        const token = process.env.SONAR_TOKEN;
        result.sonarMainCommit = null;
        try {
          const headers = token ? { Authorization: 'Bearer ' + token } : {};
          const url = 'https://sonarcloud.io/api/qualitygates/project_status?projectKey=' + encodeURIComponent(key);
          const res = await fetch(url, { headers });
          if (res.ok) {
            const data = await res.json();
            result.sonarConnected = true;
            result.sonarStatus = data?.projectStatus?.status || 'UNKNOWN';
            if (result.sonarStatus === 'NONE') result.sonarStatus = 'NOT_COMPUTED';
          } else if (res.status === 404) {
            result.sonarStatus = 'NOT_CONNECTED';
          } else {
            result.sonarConnected = true;
            result.sonarStatus = 'API_ERROR_' + res.status;
          }
          const br = await fetch('https://sonarcloud.io/api/project_branches/list?project=' + encodeURIComponent(key), { headers });
          if (br.ok) {
            const bd = await br.json();
            const mainBranch = (bd.branches || []).find((b) => b.isMain);
            result.sonarMainCommit = mainBranch?.commit?.sha || null;
            result.sonarAnalysisDate = mainBranch?.analysisDate || null;
          }
        } catch (err) {
          result.sonarStatus = 'FETCH_FAILED';
        }
        // The gate on main only describes what Sonar analyzed. If main moved after the last
        // analysis, the reported status is stale and does not count as OK.
        let localMain = null;
        try { localMain = git(repoRoot, ['rev-parse', 'main']).trim(); } catch (e) {}
        result.sonarUpToDate = Boolean(result.sonarMainCommit && localMain && result.sonarMainCommit === localMain);
        // Committing runs/ logs moves main without changing analyzed source.
        // If the latest SonarQube analysis of main is OK and every newer main commit
        // only changed runs/, that OK still describes the code and counts as passing.
        result.sonarRunsOnlyDrift = false;
        if (!result.sonarUpToDate && result.sonarMainCommit && localMain) {
          try {
            git(repoRoot, ['merge-base', '--is-ancestor', result.sonarMainCommit, localMain]);
            const changed = git(repoRoot, ['diff', '--name-only', result.sonarMainCommit, localMain])
              .split(/\n/).map((line) => line.trim()).filter(Boolean);
            result.sonarRunsOnlyDrift = changed.every((name) => name === 'runs' || name.startsWith('runs/'));
          } catch (e) {
            result.sonarRunsOnlyDrift = false;
          }
        }
        if (result.sonarStatus === 'OK' && !result.sonarUpToDate && !result.sonarRunsOnlyDrift) {
          result.sonarStatus = 'OK_STALE';
        }
        result.sonarPassed = result.sonarStatus === 'OK';

        if (useBranch) {
          if (!result.localChecksPassed) {
            result.mergeDecision = 'not merged: local tests or hygiene checks failed';
          } else if (result.sonarConnected) {
            if (result.sonarPassed) {
              git(repoRoot, ['merge', '-q', '--no-ff', '-m', 'Merge ' + branch + ' (SonarQube quality gate OK)', branch]);
              result.merged = true;
              result.mergeDecision = 'merged into main: SonarQube Cloud quality gate OK';
            } else {
              result.mergeDecision = 'held on branch ' + branch + ': SonarQube Cloud quality gate on main is ' + result.sonarStatus + ', not OK';
            }
          } else if (process.env.NIGHTSWEEP_ALLOW_MERGE_WITHOUT_SONAR === '1') {
            git(repoRoot, ['merge', '-q', '--no-ff', '-m', 'Merge ' + branch + ' (local checks passed; SonarQube Cloud not connected)', branch]);
            result.merged = true;
            result.mergeDecision = 'merged into main on local checks only: SonarQube Cloud not connected';
          } else {
            result.mergeDecision = 'held on branch ' + branch + ': SonarQube Cloud not connected, so the change is not merged into main';
          }
        } else if (mode === 'dry-run') {
          result.mergeDecision = 'dry-run: no code change, nothing to merge';
        }

        // passed means the change is good to keep. With Sonar connected it also needs Sonar OK.
        result.passed = result.localChecksPassed && (!result.sonarConnected || result.sonarPassed);
      } catch (err) {
        result.details += '; gate error: ' + err.message;
        result.passed = false;
      }

      appendEffect(runsDir, 'verify_quality_gate', input, result);
      return result;
    }
  });

  const writeMorningReportTool = tool({
    name: 'write_morning_report',
    description: 'Writes morning report in Markdown and HTML with UTC timestamps.',
    async execute({ shiftId, summary, findingsCount, fixedChoreId, gatePassed, crashRecovered, sonarStatus, mergeDecision, localChecksPassed }) {
      const input = { shiftId, summary, findingsCount, fixedChoreId, gatePassed, crashRecovered, sonarStatus, mergeDecision };
      const nowUtc = new Date().toUTCString();

      const mdContent = `# NightSweep Morning Report
Shift ID: ${shiftId}
Timestamp (UTC): ${nowUtc}

## Summary
${summary}

- Findings Count: ${findingsCount}
- Fixed Chore ID: ${fixedChoreId || 'None'}
- Local checks (tests and hygiene) passed: ${localChecksPassed === undefined || localChecksPassed === null || localChecksPassed === '' ? (gatePassed ? 'Yes' : 'No') : (localChecksPassed === true || localChecksPassed === 'true' ? 'Yes' : 'No')}
- SonarQube Cloud quality gate: ${sonarLabel(sonarStatus)}
- Merge decision: ${mergeDecision || 'nothing to merge'}
- Crash Recovered: ${crashRecovered ? 'Yes' : 'No'}

## Shift Assessment & Skipped Human Review
- Local checks are the sample-app unit tests plus simple hygiene rules. They are not the SonarQube Cloud quality gate.
- Skipped Items: Manual deep security pentesting and senior architect code review (deferred to human review stage).
`;

      const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>NightSweep Morning Report - ${shiftId}</title>
  <style>
    body { font-family: sans-serif; margin: 40px; background: #f5f7fa; color: #333; }
    .card { background: white; padding: 24px; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1); }
    h1 { color: #2c3e50; }
    .meta { color: #7f8c8d; font-size: 0.9em; margin-bottom: 20px; }
    ul { line-height: 1.6; }
  </style>
</head>
<body>
  <div class="card">
    <h1>NightSweep Morning Report</h1>
    <div class="meta">Shift ID: ${shiftId} | Timestamp (UTC): ${nowUtc}</div>
    <h2>Summary</h2>
    <p>${summary}</p>
    <ul>
      <li><strong>Findings Count:</strong> ${findingsCount}</li>
      <li><strong>Fixed Chore ID:</strong> ${fixedChoreId || 'None'}</li>
      <li><strong>Local checks (tests and hygiene) passed:</strong> ${localChecksPassed === undefined || localChecksPassed === null || localChecksPassed === '' ? (gatePassed ? 'Yes' : 'No') : (localChecksPassed === true || localChecksPassed === 'true' ? 'Yes' : 'No')}</li>
      <li><strong>SonarQube Cloud quality gate:</strong> ${sonarLabel(sonarStatus)}</li>
      <li><strong>Merge decision:</strong> ${mergeDecision || 'nothing to merge'}</li>
      <li><strong>Crash Recovered:</strong> ${crashRecovered ? 'Yes' : 'No'}</li>
    </ul>
    <h2>Shift Assessment & Skipped Human Review</h2>
    <p>Local checks are the sample-app unit tests plus simple hygiene rules. They are not the SonarQube Cloud quality gate. Manual deep security pentesting and senior architect code review were skipped and remain pending human review.</p>
  </div>
</body>
</html>
`;

      mkdirSync(runsDir, { recursive: true });
      writeFileSync(join(runsDir, 'morning-report.md'), mdContent, 'utf8');
      writeFileSync(join(runsDir, 'morning-report.html'), htmlContent, 'utf8');

      const result = {
        written: true,
        mdPath: join(runsDir, 'morning-report.md'),
        htmlPath: join(runsDir, 'morning-report.html')
      };

      appendEffect(runsDir, 'write_morning_report', input, result);
      return result;
    }
  });

  return [
    scanCodebaseTool,
    runTirionFixTool,
    verifyQualityGateTool,
    writeMorningReportTool
  ];
}
