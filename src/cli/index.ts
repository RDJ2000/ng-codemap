#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildMap } from '../build.js';
import { buildGraph } from '../graph/build-graph.js';
import { renderArchitectureHtml, VIEW_FILE } from '../view/render.js';
import { ALL_TARGETS, initInstructions, type Target } from '../init.js';
import { findStale, writeOutput } from '../output/write.js';
import { watchProject } from '../watch.js';
import { buildForms, controlName, findControls, renderTrace, traceControl } from '../trace.js';
import { buildState, findFields, renderFieldTrace, traceField } from '../state-trace.js';
import { buildTriggers, findTriggers, renderHotspots, renderTriggerBlock } from '../triggers.js';

const HELP = `ng-codemap - deterministic, offline code map for Angular projects

Usage:
  ng-codemap build [root] [--out <dir>] [--include <glob>]...
  ng-codemap watch [root] [--out <dir>] [--include <glob>]... [--debounce <ms>]
  ng-codemap check [root] [--out <dir>]
  ng-codemap triggers <Class>[.<trigger or method>] [root] [--include <glob>]...
  ng-codemap trace <target> [root] [--include <glob>]... [--json]
  ng-codemap view [root] [--out <dir>] [--include <glob>]... [--no-open]
  ng-codemap init [root] [--targets claude,copilot,cursor,agents] [--out <dir>] [--dry-run] [--remove]

view builds the map and writes <out>/architecture.html, an offline interactive page (route map,
click-to-trace, search, "copy context for AI"), then opens it unless --no-open is given.

trace shows what changes a reactive form control or a state field (signal, subject, assigned property),
what makes that code run, and what listens to it or runs because it changed.
<target> is Component.form.path, form.path, a control name, Class.field or a field name.

triggers is the reverse: for each template event, lifecycle hook, listener or effect of a class, the
methods it goes through and every control or field it changes. Add .<name> to keep only the triggers
named so or going through that method. Without it, hotspots come first.

init adds a short "use the code map first" block to the instruction files AI tools read
(CLAUDE.md, .github/copilot-instructions.md, .cursor/rules/ng-codemap.mdc, AGENTS.md). Your existing
content is kept; run it again to refresh the block, or with --remove to take it out.
Default targets: claude, copilot, cursor.

Options:
  --out       output folder, relative to root (default .codemap)
  --include   glob relative to root (default src/**/*.ts); repeatable
  --debounce  watch: quiet period in ms before updating (default 300)

watch keeps the map fresh while you edit: it re-analyses only what changed and rewrites only the
output files whose content changed. Restart it after changing dependencies (npm install).

Exit codes: 0 ok, 1 stale map (check) or error.
`;

interface Parsed {
  cmd: string;
  root: string;
  out: string;
  include: string[];
  debounce: number;
  targets?: Target[];
  dryRun: boolean;
  remove: boolean;
  open: boolean;
  query?: string;
  json: boolean;
}

/** Opens a file with the system's default application; failing to open is not an error. */
function openFile(file: string): void {
  const command = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(command, [file], { detached: true, stdio: 'ignore' });
  child.on('error', () => console.warn(`Could not open it automatically: ${file}`));
  child.unref();
}

function parse(argv: string[]): Parsed {
  const [cmd = 'help', ...rest] = argv;
  const p: Parsed = { cmd, root: '.', out: '.codemap', include: [], debounce: 300, dryRun: false, remove: false, open: true, json: false };
  let positional = 0;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === '--dry-run') p.dryRun = true;
    else if (a === '--remove') p.remove = true;
    else if (a === '--no-open') p.open = false;
    else if (a === '--json') p.json = true;
    else if (a === '--targets') {
      const list = (rest[++i] ?? '').split(',').map((t) => t.trim()).filter(Boolean);
      const bad = list.filter((t) => !ALL_TARGETS.includes(t as Target));
      if (bad.length || !list.length) throw new Error(`--targets expects a comma list of: ${ALL_TARGETS.join(', ')}`);
      p.targets = list as Target[];
    } else if (a === '--out') {
      const value = rest[++i];
      if (!value || value.startsWith('--')) throw new Error('--out needs a folder name');
      p.out = value;
    }
    else if (a === '--include') p.include.push(rest[++i] ?? '');
    else if (a === '--debounce') p.debounce = Number(rest[++i]) || p.debounce;
    else if (!a.startsWith('--')) {
      if ((cmd === 'trace' || cmd === 'triggers') && positional++ === 0) p.query = a;
      else p.root = a;
    }
  }
  return p;
}

async function main() {
  const p = parse(process.argv.slice(2));
  const root = path.resolve(p.root);
  const outDir = path.resolve(root, p.out);

  if (p.cmd === 'build') {
    const result = await buildMap({ root, include: p.include.length ? p.include : undefined });
    const s = writeOutput(result, outDir);
    console.log(`Mapped ${s.files} files (Angular ${result.env.version ?? 'unknown'}) -> ${path.relative(process.cwd(), outDir) || '.'}`);
    console.log(`~${s.sourceTokens} source tokens -> ~${s.mapTokens} map tokens (${s.reductionPct}% smaller, estimate)`);
    for (const w of new Set(result.env.warnings)) console.warn(`warning: ${w}`);
    return;
  }

  if (p.cmd === 'view') {
    const result = await buildMap({ root, include: p.include.length ? p.include : undefined });
    writeOutput(result, outDir);
    const graph = buildGraph(result.entries);
    const file = path.join(outDir, VIEW_FILE);
    writeFileSync(file, renderArchitectureHtml(graph, { title: path.basename(root), mapDir: path.relative(root, outDir) }));
    console.log(`${graph.nodes.length} nodes, ${graph.links.length} links -> ${path.relative(process.cwd(), file)}`);
    for (const w of new Set(result.env.warnings)) console.warn(`warning: ${w}`);
    if (p.open) openFile(file);
    return;
  }

  if (p.cmd === 'triggers') {
    if (!p.query) throw new Error('triggers needs a class, for example: ng-codemap triggers OrderComponent or OrderComponent.ngOnInit');
    const [owner, ...rest] = p.query.split('.');
    const filter = rest.join('.');
    const result = await buildMap({ root, include: p.include.length ? p.include : undefined });
    for (const w of new Set(result.env.warnings)) console.warn(`warning: ${w}`);
    const all = buildTriggers(result.entries);
    const classes = all.filter((c) => c.owner === owner);
    if (!classes.length) {
      const known = all.map((c) => c.owner);
      throw new Error(`No class "${owner}" with forms or state. ${known.length ? `Known: ${known.slice(0, 30).join(', ')}` : ''}`);
    }
    for (const c of classes) {
      const blocks = findTriggers(c, filter);
      if (p.json) {
        console.log(JSON.stringify({ ...c, triggers: blocks }, null, 1));
        continue;
      }
      console.log(`${c.owner} (${c.file})`);
      if (!filter) console.log(renderHotspots(c).join('\n'));
      console.log(blocks.length ? blocks.map((b) => `\n${renderTriggerBlock(b)}`).join('\n') : `Nothing matches "${filter}".`);
    }
    return;
  }

  if (p.cmd === 'trace') {
    if (!p.query) throw new Error('trace needs a form control or a state field, for example: ng-codemap trace OrderComponent.form.total');
    // Reads the source, so it never answers from a stale map and writes nothing.
    const result = await buildMap({ root, include: p.include.length ? p.include : undefined });
    const models = buildForms(result.entries);
    const matches = findControls(models, p.query);
    const states = buildState(result.entries);
    const fields = findFields(states, p.query);
    for (const w of new Set(result.env.warnings)) console.warn(`warning: ${w}`);
    if (!matches.length && !fields.length) {
      const known = [
        ...models.flatMap((m) => m.roots.map((r) => `${m.owner}.${r.name}`)),
        ...states.flatMap((m) => m.fields.map((f) => `${m.owner}.${f.name}`)),
      ];
      const list = known.length ? `Known: ${known.slice(0, 30).join(', ')}${known.length > 30 ? ', …' : ''}` : 'No reactive forms or state found.';
      throw new Error(`Nothing matches "${p.query}". ${list}`);
    }
    if (p.json) {
      const json = { controls: matches.map((m) => traceControl(m.model, m.control)), fields: fields.map((f) => traceField(f.model, f.field)) };
      console.log(JSON.stringify(json, null, 1));
    } else if (matches.length + fields.length > 5) {
      console.log(`"${p.query}" matches ${matches.length + fields.length} controls and fields; name one of:`);
      for (const m of matches) console.log(`  ${m.model.owner}.${controlName(m.control)}`);
      for (const f of fields) console.log(`  ${f.model.owner}.${f.field.name}`);
    } else {
      const controls = matches.map((m) => renderTrace(m.model, traceControl(m.model, m.control)));
      const states = fields.map((f) => renderFieldTrace(f.model, traceField(f.model, f.field)));
      console.log([...controls, ...states].join('\n'));
    }
    return;
  }

  if (p.cmd === 'watch') {
    const time = () => new Date().toLocaleTimeString();
    const watcher = watchProject({
      root,
      outDir,
      include: p.include.length ? p.include : undefined,
      debounceMs: p.debounce,
      onUpdate: (u) => {
        if (u.initial) {
          console.log(`[${time()}] mapped ${u.stats.files} files in ${u.ms}ms -> ${path.relative(process.cwd(), outDir) || '.'} (watching, Ctrl+C to stop)`);
          return;
        }
        const files = u.changed.length > 3 ? `${u.changed.slice(0, 3).join(', ')} +${u.changed.length - 3}` : u.changed.join(', ');
        console.log(`[${time()}] ${files}: re-analysed ${u.reparsed}, reused ${u.reused}, wrote ${u.written.length} files in ${u.ms}ms`);
      },
      onError: (err) => console.error(`[${time()}] update failed: ${err instanceof Error ? err.message : err}`),
    });
    await watcher.ready;
    await new Promise<void>((resolve) => {
      for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => resolve());
    });
    watcher.close();
    return;
  }

  if (p.cmd === 'init') {
    const actions = initInstructions(root, { targets: p.targets, out: p.out, dryRun: p.dryRun, remove: p.remove });
    for (const a of actions) console.log(`${p.dryRun ? '(dry run) ' : ''}${a.action.padEnd(9)} ${a.file}`);
    if (!p.remove && !p.dryRun) {
      console.log(`\nNext: run \`ng-codemap build\` (or \`watch\`) so ${p.out}/ exists.`);
      console.log(`Note: if ${p.out}/ is in .gitignore, some tools (Cursor, Copilot) will not index it; leave it un-ignored or open it explicitly.`);
    }
    return;
  }

  if (p.cmd === 'check') {
    const stale = findStale(root, outDir);
    if (stale.length) {
      console.error(`Map is stale (${stale.length} changed): ${stale.slice(0, 10).join(', ')}`);
      process.exitCode = 1;
    } else console.log('Map is up to date.');
    return;
  }

  console.log(HELP);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
