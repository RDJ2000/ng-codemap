// Verifies every line range in graph.json against the real source text.
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2]);
const entries = JSON.parse(readFileSync(path.join(root, '.codemap/graph.json'), 'utf8'));
const cache = new Map();
const lines = (f) => {
  if (!cache.has(f)) cache.set(f, readFileSync(path.join(root, f), 'utf8').split(/\r?\n/));
  return cache.get(f);
};

let checked = 0;
const problems = [];
const fail = (what, file, detail) => problems.push(`${file}: ${what} ${detail}`);

for (const e of entries) {
  const src = lines(e.file);
  for (const s of e.symbols) {
    if (s.detail === 'effect' && s.name.startsWith('effect@')) {
      checked++;
      if (!/effect\(/.test(src[s.start - 1] ?? '')) fail('effect start', e.file, `${s.name} L${s.start}`);
      continue;
    }
    checked++;
    if (s.start < 1 || s.end > src.length || s.end < s.start) {
      fail('out of range', e.file, `${s.name} L${s.start}-${s.end}`);
      continue;
    }
    // A range may begin at decorators, which can span several lines before the name appears.
    const startsWithDecorator = (src[s.start - 1] ?? '').trim().startsWith('@');
    const head = src.slice(s.start - 1, startsWithDecorator ? s.end : Math.min(s.end, s.start + 3)).join('\n');
    if (!head.includes(s.name) && !(s.name === 'constructor' && head.includes('constructor'))) {
      fail('name not at start', e.file, `${s.kind} ${s.name} L${s.start}-${s.end} -> "${src[s.start - 1]?.trim()}"`);
    }
    const last = (src[s.end - 1] ?? '').trim();
    if (!/[};)\],]$/.test(last)) fail('odd end', e.file, `${s.name} L${s.end} -> "${last}"`);
  }
  // Resolved edge targets must point at the named member.
  for (const x of e.edges) {
    if (!x.toFile || !x.toRange) continue;
    checked++;
    const target = (x.toName ?? x.to).split('.').pop().replace(/\(.*$/, '');
    const tsrc = lines(x.toFile.endsWith('.ts') ? x.toFile : `${x.toFile}.ts`);
    const decorated = (tsrc[x.toRange[0] - 1] ?? '').trim().startsWith('@');
    const head = tsrc.slice(x.toRange[0] - 1, decorated ? x.toRange[1] : x.toRange[0] + 3).join('\n');
    // createActionGroup keys are written as 'Load Success' for loadSuccess; feature selectors are generated.
    const first = (tsrc[x.toRange[0] - 1] ?? '').trim();
    const key = /^['"]?([A-Za-z][\w ]*)['"]?\s*:/.exec(first)?.[1];
    const eventName = key?.split(' ').map((w, i) => (i ? w[0].toUpperCase() : w[0].toLowerCase()) + w.slice(1)).join('');
    const featureSelector = target.startsWith('select') && /createFeature\(/.test(head);
    if (!head.includes(target) && eventName !== target && !featureSelector) fail('edge target', e.file, `${x.kind} ${x.from} -> ${x.to} @${x.toFile}:L${x.toRange.join('-')} head="${tsrc[x.toRange[0] - 1]?.trim()}"`);
  }
  for (const t of e.templates) {
    const tsrc = t.inline ? src : lines(t.file);
    for (const b of t.blocks) {
      checked++;
      const first = (tsrc[b.start - 1] ?? '').trim();
      const last = (tsrc[b.end - 1] ?? '').trim();
      const label = b.label.split(/[ (]/)[0];
      const ok = label.startsWith('@')
        ? first.includes(label) || first.startsWith('}')
        : label.startsWith('<ng-content')
          ? first.includes('<ng-content')
          : first.includes(label.replace('*', '')) || first.includes('*');
      if (!ok) fail('template block start', t.file, `${b.label} L${b.start} -> "${first}"`);
      // A branch ends on the line that opens the next one: "} @else {".
      if (!/[}>;]$/.test(last) && !last.endsWith('`') && !/^\}\s*@/.test(last)) fail('template block end', t.file, `${b.label} L${b.end} -> "${last}"`);
    }
    for (const x of t.edges) {
      checked++;
      const line = (tsrc[x.line - 1] ?? '');
      const key = x.from.replace(/^[\[(|<]\s*|[\])>]$/g, '').trim();
      if (x.kind === 'event' || x.kind === 'child-bind') {
        // Two-way binding [(x)] is reported as the outputs xChange / ngModelChange.
        const bare = key.replace(/^\(|\)$/g, '');
        const twoWay = bare.endsWith('Change') && (line.includes(`[(${bare.slice(0, -6)})]`) || line.includes('[(ngModel)]'));
        if (!line.includes(bare) && !twoWay) fail('template edge line', t.file, `${x.from} L${x.line} -> "${line.trim()}"`);
      }
    }
  }
  for (const r of e.routes) {
    checked++;
    const rsrc = lines(e.file);
    if (!/path|redirect|\{/.test(rsrc[r.line - 1] ?? '')) fail('route line', e.file, `${r.path} L${r.line}`);
  }
}

console.log(`checked ${checked} ranges/links across ${entries.length} files`);
console.log(problems.length ? `PROBLEMS (${problems.length}):\n` + problems.join('\n') : 'all ranges verified against source');
