// Live smoke test: runs `ng-codemap watch` on a project, edits a file, and prints what the CLI reports.
// Usage: node scripts/watch-smoke.mjs <project root> <relative ts file to edit>
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] ?? 'examples/taskboard');
const rel = process.argv[3] ?? 'src/app/features/tasks/task-utils.ts';
const target = path.join(root, rel);
const original = readFileSync(target, 'utf8');
const cli = path.resolve(import.meta.dirname, '../dist/cli/index.js');

const child = spawn(process.execPath, [cli, 'watch', root, '--debounce', '150'], { stdio: ['ignore', 'pipe', 'inherit'] });
const lines = [];
child.stdout.on('data', (d) => {
  for (const l of String(d).split('\n').filter(Boolean)) {
    lines.push(l);
    console.log('  cli>', l);
  }
});
const waitFor = async (n, ms = 15000) => {
  const t0 = Date.now();
  while (lines.length < n) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for output line ${n}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

try {
  await waitFor(1);
  console.log('editing', rel, '(adds an exported helper)');
  writeFileSync(target, original + '\nexport const isHighPriority = (task: Task): boolean => task.priority === \'high\';\n');
  await waitFor(2);
  const entry = readFileSync(path.join(root, '.codemap/files', rel + '.md'), 'utf8');
  console.log(entry.includes('isHighPriority') ? 'OK: new function is in the map' : 'FAIL: new function missing from the map');
  console.log('restoring', rel);
  writeFileSync(target, original);
  await waitFor(3);
  const restored = readFileSync(path.join(root, '.codemap/files', rel + '.md'), 'utf8');
  console.log(restored.includes('isHighPriority') ? 'FAIL: stale function still in the map' : 'OK: map is back to the original');
} finally {
  writeFileSync(target, original);
  child.kill('SIGINT');
}
