import type { AngularMeta, CodeSymbol, Edge, FileEntry, RouteEntry, TemplateEntry } from '../core/types.js';
import { splitRegions, type Region } from './regions.js';

const range = (s: number, e: number) => (s === e ? `L${s}` : `L${s}-${e}`);

export interface RenderOptions {
  /** A class with more member entries than this is split into region files. */
  splitThreshold: number;
}

export const DEFAULT_RENDER: RenderOptions = { splitThreshold: 40 };

export interface Rendered {
  main: string;
  /** Extra files for huge classes: name is a suffix like "r1" -> files/<path>.r1.md */
  parts: { name: string; text: string }[];
}

/** " @path:L1-9" when the edge target is in another file. */
function where(edge: Edge, file: string): string {
  return edge.toFile && edge.toRange && edge.toFile !== file ? ` @${edge.toFile}:${range(...edge.toRange)}` : '';
}

function metaTag(m: AngularMeta | undefined, sym: CodeSymbol): string {
  const parts: string[] = [];
  if (m) {
    parts.push(m.kind + (m.selector ? ` <${m.selector}>` : ''));
    if (m.standalone === true) parts.push('standalone');
    if (m.standalone === false) parts.push('module-based');
    if (m.templateFile) parts.push(`tpl: ${m.templateFile}`);
    if (m.inlineTemplate) parts.push('inline tpl');
    if (m.host?.length) parts.push(`host: ${m.host.join(',')}`);
  }
  if (sym.detail) parts.push(sym.detail);
  return parts.length ? ` [${parts.join(' | ')}]` : '';
}

function edgeNotes(edges: Edge[], file: string): string {
  const of = (k: Edge['kind'], f: (e: Edge) => string) => edges.filter((e) => e.kind === k).map(f);
  const calls = of('call', (e) => `${e.to}${e.uncertain ? '?' : ''}${where(e, file)}`);
  const http = of('http', (e) => `${e.to}${e.uncertain ? '?' : ''}`);
  const reads = of('read', (e) => e.to);
  const writes = of('write', (e) => `${e.to}${e.detail === 'untracked' ? '(untracked)' : ''}`);
  const emits$ = of('emit', (e) => e.to);
  const injects = of('inject', (e) => `${e.to}${where(e, file)}`);
  // Group events (`Group.event`) all live in one file: give the line here and name the file once.
  const groupFiles = new Set<string>();
  const action = (e: Edge) => {
    if (!e.to.includes('.') || !e.toRange || !e.toFile || e.toFile === file) return `${e.to}${where(e, file)}`;
    if (e.to.split('.')[1]!.startsWith('select')) return `${e.to}${where(e, file)}`;
    groupFiles.add(e.toFile);
    return `${e.to}:L${e.toRange[0]}`;
  };
  const emits = of('ngrx-emit', action);
  const selects = of('ngrx-select', (e) => `${e.to}${where(e, file)}`);
  // A reducer's list shows where each on() is; the action files are named once, at the end.
  const handles = of('ngrx-on', (e) => `${e.to} L${e.line}`);
  const actionFiles = [...new Set(edges.filter((e) => e.kind === 'ngrx-on' && e.toFile && e.toFile !== file).map((e) => e.toFile))];
  const listens = of('ngrx-effect', action);
  const out: string[] = [];
  if (handles.length) {
    out.push(`handles ${handles.join(', ')}${actionFiles.length ? ` (actions in ${actionFiles.join(', ')})` : ''}`);
  }
  if (listens.length) out.push(`listens ${listens.join(', ')}`);
  if (injects.length) out.push(`inject ${injects.join(', ')}`);
  if (calls.length) out.push(`-> ${calls.join(', ')}`);
  if (emits$.length) out.push(`emits ${emits$.join(',')}`);
  if (http.length) out.push(`[${http.join(', ')}]`);
  if (reads.length) out.push(`reads ${reads.join(',')}`);
  if (writes.length) out.push(`writes ${writes.join(',')}`);
  if (emits.length) out.push(`dispatch ${emits.join(', ')}`);
  if (selects.length) out.push(`select ${selects.join(', ')}`);
  if (groupFiles.size) out.push(`(actions in ${[...groupFiles].join(', ')})`);
  return out.join(' ');
}

const listLines = (map: Record<string, number[]>, cap = Infinity) => {
  const items = Object.entries(map).map(
    ([name, lines]) => `${name}(${lines.slice(0, 4).map((l) => `L${l}`).join(',')}${lines.length > 4 ? ',…' : ''})`,
  );
  return items.length > cap ? `${items.slice(0, cap).join(' ')} … +${items.length - cap}` : items.join(' ');
};

function edgeRow(x: Edge, file: string): { line: number; depth: number; text: string } {
  const at = range(x.line, x.line);
  let text: string;
  switch (x.kind) {
    case 'uses-component':
      text = `${at} <${x.to}>${x.toName ? ` -> ${x.toName}${where(x, file)}` : ''}`;
      break;
    case 'child-bind':
      text = `${at} ${x.from}=${x.detail ?? '?'}${x.toName ? ` -> ${x.toName}${where(x, file)}` : ''}`;
      break;
    case 'uses-pipe':
    case 'uses-directive':
      text = `${at} ${x.from} -> ${x.to}${where(x, file)}`;
      break;
    default: {
      const elsewhere = where(x, file);
      text = `${at} ${x.from} -> ${x.to}${elsewhere || (x.toRange ? ` ${range(...x.toRange)}` : '')}`;
    }
  }
  return { line: x.line, depth: 99, text };
}

function templateLines(t: TemplateEntry, file: string, opts: { maxDepth?: number; edge?: (e: Edge) => boolean; summary?: boolean } = {}): string[] {
  const out: string[] = [`tpl ${t.inline ? '(inline)' : t.file}`];
  const rows = [
    ...t.blocks
      .filter((b) => opts.maxDepth === undefined || b.depth <= opts.maxDepth)
      .map((b) => ({ line: b.start, depth: b.depth, text: `${range(b.start, b.end)} ${b.label}` })),
    // Edges are indented one level below the innermost block that contains them.
    ...t.edges
      .filter((e) => !opts.edge || opts.edge(e))
      .map((x) => {
        const row = edgeRow(x, file);
        const inside = t.blocks.filter((b) => b.start <= x.line && x.line <= b.end).reduce((m, b) => Math.max(m, b.depth + 1), 0);
        return { ...row, depth: inside };
      }),
  ].sort((a, b) => a.line - b.line || a.depth - b.depth);
  for (const r of rows) out.push(`  ${'  '.repeat(r.depth)}${r.text}`);
  if (opts.summary !== false) {
    const cap = opts.maxDepth === undefined ? Infinity : 12;
    if (Object.keys(t.reads).length) out.push(`  reads: ${listLines(t.reads, cap)}`);
    if (Object.keys(t.pipes).length) out.push(`  pipes: ${listLines(t.pipes)}`);
    if (Object.keys(t.controls).length) out.push(`  controls: ${listLines(t.controls)}`);
    if (t.refs.length) out.push(`  refs: ${t.refs.map((r) => `#${r.name}<${r.tag}>L${r.line}`).join(' ')}`);
  }
  return out;
}

function routeLine(r: RouteEntry, file: string): string {
  const target = r.redirectTo ? `redirect ${r.redirectTo}` : r.target ?? '(layout)';
  const tag = r.kind === 'lazy-component' || r.kind === 'lazy-routes' ? ' [lazy]' : '';
  const guards = r.guards.length ? ` guards: ${r.guards.join(',')}` : '';
  const resolve = r.resolvers.length ? ` resolve: ${r.resolvers.join(',')}` : '';
  const data = r.data ? ` data: ${r.data}` : '';
  const src = r.targetFile && r.targetFile !== file ? ` @${r.targetFile}` : '';
  const inherited = r.inherited.length ? ` inherited: ${[...new Set(r.inherited)].join(',')}` : '';
  const parentData = r.parentData ? ` parent data: ${r.parentData}` : '';
  return `L${r.line} ${r.path} -> ${target}${tag}${src}${guards}${inherited}${data}${parentData}${resolve}`;
}

const WIRING: { kind: Edge['kind']; detail?: string; label: string }[] = [
  { kind: 'import', detail: 'imports', label: 'imports' },
  { kind: 'import', detail: 'declarations', label: 'declares' },
  { kind: 'import', detail: 'exports', label: 'exports' },
  { kind: 'bootstrap', label: 'bootstrap' },
];

function wiringLines(owner: string, e: FileEntry): string[] {
  const out: string[] = [];
  for (const w of WIRING) {
    const names = e.edges.filter((x) => x.from === owner && x.kind === w.kind && (!w.detail || x.detail === w.detail));
    if (names.length) out.push(`${w.label}: ${names.map((x) => x.to).join(', ')}`);
  }
  const prov = e.edges.filter((x) => x.from === owner && x.kind === 'provide');
  if (prov.length) out.push(`providers: ${prov.map((x) => (x.detail ? `${x.to}(${x.detail})` : x.to)).join(', ')}`);
  return out;
}

function memberLines(m: CodeSymbol, cls: CodeSymbol, e: FileEntry): string[] {
  // A derived member's reads are already listed as deps.
  const notes = edgeNotes(
    e.edges.filter((x) => x.from === `${cls.name}.${m.name}` && !(x.kind === 'read' && m.deps?.includes(x.to))),
    e.file,
  );
  const deps = m.deps?.length ? ` deps: ${m.deps.join(',')}` : '';
  const label = m.detail ? `${m.name}(${m.detail})` : m.name;
  const writes = m.writes?.length ? ` writes ${m.writes.join(',')}` : '';
  // `return this.http.get(...)` says nothing the endpoint annotation does not.
  const restatesHttp = /^return this\.\w+\.(get|post|put|patch|delete)\b/.test(m.body ?? '') &&
    e.edges.some((x) => x.kind === 'http' && x.from === `${cls.name}.${m.name}`);
  const body = m.body && !restatesHttp ? ` = ${m.body}` : '';
  return [
    `${range(m.start, m.end)} ${label}${deps}${notes ? ` ${notes}` : ''}${writes}${body}`,
    ...(m.flow ?? []).map((f) => `    flow: ${f}`),
  ];
}

interface ClassParts {
  head: string[];
  simpleState: CodeSymbol[];
  members: CodeSymbol[];
}

function classParts(cls: CodeSymbol, e: FileEntry): ClassParts {
  const head: string[] = [
    `## ${cls.name} ${range(cls.start, cls.end)}${metaTag(e.meta.find((m) => m.className === cls.name), cls)}`,
  ];
  const base = e.edges.find((x) => x.kind === 'extends' && x.from === cls.name);
  if (base) head.push(`extends: ${base.to}${where(base, e.file)}`);
  const injected = [
    ...new Map(
      e.edges
        .filter((x) => x.kind === 'inject' && x.from === cls.name)
        .map((x) => [x.to, `${x.to}${where(x, e.file)}`] as const),
    ).values(),
  ];
  if (injected.length) head.push(`inject: ${injected.join(', ')}`);
  const endpoints = e.edges.filter((x) => x.kind === 'http' && x.from === cls.name);
  if (endpoints.length) {
    head.push(`inherited endpoints: ${endpoints.map((x) => `${x.detail} ${x.to}${x.uncertain ? '?' : ''}`).join(' | ')}`);
  }
  head.push(...wiringLines(cls.name, e));

  const hasWork = (s: CodeSymbol) =>
    s.deps?.length || s.flow?.length || e.edges.some((x) => x.from === `${cls.name}.${s.name}`);
  const props = e.symbols.filter(
    (s) => s.kind === 'property' && s.owner === cls.name && (s.detail || hasWork(s)),
  );
  const members = [...e.symbols.filter((s) => s.kind === 'method' && s.owner === cls.name), ...props.filter(hasWork)].sort(
    (a, b) => a.start - b.start,
  );
  return { head, simpleState: props.filter((s) => !hasWork(s)), members };
}

const stateLine = (state: CodeSymbol[], cap = Infinity) => {
  const items = state.map((s) => `${range(s.start, s.end)} ${s.name}(${s.detail})`);
  return `state: ${items.slice(0, cap).join(' | ')}${items.length > cap ? ` | … +${items.length - cap}` : ''}`;
};

/** The members of a signalStore, one compact line per kind. */
function storeLines(store: CodeSymbol, e: FileEntry): string[] {
  if (!store.detail?.startsWith('signalStore')) return [];
  const members = e.symbols.filter((s) => s.owner === store.name);
  const withLines = (list: CodeSymbol[]) => list.map((s) => `${s.name} ${range(s.start, s.end)}`).join(', ');
  const state = members.filter((s) => s.detail === 'state');
  const computed = members.filter((s) => s.detail === 'computed');
  const props = members.filter((s) => s.detail === 'prop');
  const methods = members.filter((s) => s.kind === 'method');
  const out: string[] = [];
  if (state.length) out.push(`  state: ${state.map((s) => s.name).join(', ')}`);
  if (computed.length) out.push(`  computed: ${withLines(computed)}`);
  if (props.length) out.push(`  props: ${withLines(props)}`);
  if (methods.length) out.push(`  methods: ${withLines(methods)}`);
  if (store.opaque?.length) out.push(`  other features: ${store.opaque.map((o) => `${o}?`).join(', ')}`);
  return out;
}

function topLevel(e: FileEntry, classNames: Set<string>): string[] {
  const out: string[] = [];
  const loose = [
    ...new Set(
      e.edges.filter((x) => ['provide', 'bootstrap', 'import'].includes(x.kind) && !classNames.has(x.from)).map((x) => x.from),
    ),
  ];
  for (const owner of loose) {
    const lines = wiringLines(owner, e);
    if (lines.length) out.push(`## ${owner}`, ...lines);
  }
  for (const s of e.symbols.filter((x) => !x.owner && x.kind !== 'class')) {
    const notes = edgeNotes(e.edges.filter((x) => x.from === s.name), e.file);
    const events = s.events?.length ? ` events: ${s.events.map((x) => `${x.name} L${x.line}`).join(', ')}` : '';
    out.push(
      `${s.kind === 'function' ? 'fn' : s.kind} ${s.name} ${range(s.start, s.end)}${s.detail ? ` (${s.detail})` : ''}${notes ? ` ${notes}` : ''}${events}${s.body ? ` = ${s.body}` : ''}`,
    );
    out.push(...storeLines(s, e));
  }
  if (e.routes.length) {
    out.push('routes:');
    for (const r of e.routes) out.push(`  ${routeLine(r, e.file)}`);
  }
  return out;
}

/**
 * One compact, line-ranged entry per source file. A class with many members is split:
 * the main file keeps an outline (regions with line spans) and each region gets its own file.
 */
export function renderFileParts(e: FileEntry, opts: RenderOptions = DEFAULT_RENDER): Rendered {
  const main: string[] = [`# ${e.file}  h:${e.hash}  (${e.lineCount} lines)`];
  const parts: Rendered['parts'] = [];
  const classNames = new Set(e.symbols.filter((s) => s.kind === 'class').map((s) => s.name));

  for (const cls of e.symbols.filter((s) => s.kind === 'class')) {
    const { head, simpleState, members } = classParts(cls, e);
    const tpls = e.templates.filter((x) => x.owner === cls.name);
    main.push(...head);

    if (members.length <= opts.splitThreshold) {
      if (simpleState.length) main.push(stateLine(simpleState));
      for (const m of members) main.push(...memberLines(m, cls, e));
      for (const t of tpls) main.push(...templateLines(t, e.file));
      continue;
    }

    // Huge class: outline here, detail in region files.
    const regions: Region[] = splitRegions(cls, members, e);
    if (simpleState.length) main.push(stateLine(simpleState, 30));
    main.push(`regions (${members.length} members, read r<N> files for detail):`);
    for (const r of regions) {
      const start = Math.min(...r.members.map((m) => m.start));
      const end = Math.max(...r.members.map((m) => m.end));
      const sample = r.members.slice(0, 5).map((m) => m.name).join(', ');
      const more = r.members.length > 5 ? `, … +${r.members.length - 5}` : '';
      const part = `r${parts.length + 1}`;
      main.push(`  ${part} ${r.name} ${range(start, end)} (${r.members.length}): ${sample}${more}  -> files/${e.file}.${part}.md`);

      const text: string[] = [`# ${e.file} ${cls.name} ${part} ${r.name}  h:${e.hash}`];
      for (const m of r.members) text.push(...memberLines(m, cls, e));
      const names = new Set(r.members.map((m) => `${cls.name}.${m.name}`));
      for (const t of tpls) {
        const mine = t.edges.filter((x) => x.kind === 'event' && names.has(x.to));
        if (mine.length) {
          text.push(`tpl ${t.inline ? '(inline)' : t.file}`, ...mine.map((x) => `  ${edgeRow(x, e.file).text}`));
        }
      }
      parts.push({ name: part, text: text.join('\n') + '\n' });
    }
    for (const t of tpls) {
      // Outline only: top-level blocks and the components used. Handlers live in the region files.
      // (calls on injected stores/services stay here: their target is not a member of any region)
      main.push(...templateLines(t, e.file, { maxDepth: 1, edge: (x) => x.kind === 'uses-component' || (x.kind === 'event' && !!x.via) }));
    }
  }

  main.push(...topLevel(e, classNames));
  if (e.warnings.length) main.push(...e.warnings.map((w) => `! ${w}`));
  return { main: main.join('\n') + '\n', parts };
}

/** Main entry text only (the full entry when the file is not split). */
export function renderFile(e: FileEntry, opts: RenderOptions = DEFAULT_RENDER): string {
  return renderFileParts(e, opts).main;
}

/**
 * Field usage index: for every interface property and enum member, where it is declared and used
 * (TypeScript and templates). Answers "what breaks if I rename X.y" without searching.
 * Returns undefined when the project declares no model fields.
 */
export function renderFields(entries: FileEntry[], maxFiles = 12): string | undefined {
  const decls = new Map<string, { owner: string; file: string; line: number }[]>();
  for (const e of entries) {
    for (const d of e.fieldDecls) {
      const key = d.name.includes('.') ? d.name : d.name;
      decls.set(key, [...(decls.get(key) ?? []), { owner: d.owner, file: e.file, line: d.line }]);
    }
  }
  if (!decls.size) return undefined;

  const refs = new Map<string, Map<string, number[]>>();
  for (const e of entries) {
    for (const r of e.fieldRefs) {
      const byFile = refs.get(r.name) ?? new Map<string, number[]>();
      const lines = byFile.get(r.file) ?? [];
      if (!lines.includes(r.line)) lines.push(r.line);
      byFile.set(r.file, lines);
      refs.set(r.name, byFile);
    }
  }

  const out = [
    '# Field usage',
    '',
    'Where each interface property / enum member is declared and used, in source and templates.',
    'Property names are matched by name only (no type information): an unrelated object with the same',
    'property name can appear. Enum members (`Enum.Member`) are exact.',
    '',
  ];
  for (const name of [...decls.keys()].sort()) {
    const where = decls.get(name)!;
    const label = name.includes('.') ? name : where.map((w) => `${w.owner}.${name}`).join(' | ');
    const declAt = where.map((w) => `${w.file}:L${w.line}`).join(', ');
    const byFile = refs.get(name);
    const files = byFile
      ? [...byFile.entries()]
          .map(([f, lines]) => [f, lines.sort((a, b) => a - b)] as const)
          .filter(([f, lines]) => !(where.some((w) => w.file === f) && lines.length === 1 && where.some((w) => w.line === lines[0])))
      : [];
    const shown = files.slice(0, maxFiles).map(([f, lines]) => `${f} ${lines.map((l) => `L${l}`).join(',')}`);
    const more = files.length > maxFiles ? ` | …+${files.length - maxFiles} files` : '';
    out.push(`${label} [${declAt}]: ${shown.length ? shown.join(' | ') + more : '(no other uses)'}`);
  }
  return out.join('\n') + '\n';
}

/** Above this many files the index lists folders and puts the file lists in `index/<folder>.md`. */
export const FOLDER_INDEX_THRESHOLD = 40;

const fileLine = (e: FileEntry): string => {
  const tags = e.meta.map((m) => `${m.kind} ${m.className}${m.selector ? ` <${m.selector}>` : ''}`);
  if (!tags.length) {
    const names = e.symbols.filter((s) => !s.owner).map((s) => s.name).slice(0, 6);
    if (names.length) tags.push(names.join(', '));
  }
  return `- ${e.file}${tags.length ? ` - ${tags.join('; ')}` : ''}`;
};

export interface RenderedIndex {
  main: string;
  /** folder -> file list, written to `index/<folder>.md` */
  folders: Map<string, string>;
}

/**
 * Start-here file: routes plus one line per file (or per folder in big projects).
 * The entry for a file is always `files/<path>.md`, so it is not repeated on every line.
 */
export function renderIndexParts(entries: FileEntry[], notes: string[]): RenderedIndex {
  const lines = [
    '# Code map',
    '',
    'Entry for a source file: `files/<path>.md` (huge classes also have `<path>.r<N>.md` region files).',
    'Entries list symbols with exact line ranges (L<start>-<end>): read only those ranges from the source.',
    '`h:` hashes detect stale entries; rebuild with `ng-codemap build`.',
    '`FIELDS.md` lists where every model field (interface property, enum member) is used: read it before renaming or removing one.',
    'Short function bodies appear after `=`; longer logic is not in the map, read it from the cited lines.',
    '',
  ];
  for (const n of notes) lines.push(`> ${n}`);
  if (notes.length) lines.push('');

  const routes = entries.flatMap((e) => e.routes.map((r) => ({ r, file: e.file })));
  if (routes.length) {
    lines.push('## Routes');
    for (const { r, file } of routes) lines.push(`- ${routeLine(r, file)}  (${file})`);
    lines.push('');
  }

  const folders = new Map<string, string>();
  if (entries.length <= FOLDER_INDEX_THRESHOLD) {
    lines.push('## Files', ...entries.map(fileLine));
  } else {
    const byDir = new Map<string, FileEntry[]>();
    for (const e of entries) {
      const dir = e.file.split('/').slice(0, -1).join('/') || '.';
      byDir.set(dir, [...(byDir.get(dir) ?? []), e]);
    }
    lines.push('## Folders (file lists in `index/<folder>.md`)');
    for (const [dir, list] of byDir) {
      const names = list
        .flatMap((e) => e.meta.map((m) => m.className))
        .concat(list.filter((e) => !e.meta.length).flatMap((e) => e.symbols.filter((s) => !s.owner).map((s) => s.name)))
        .slice(0, 8);
      lines.push(`- ${dir} (${list.length} files): ${names.join(', ')}`);
      folders.set(dir, `# ${dir}\n\n${list.map(fileLine).join('\n')}\n`);
    }
  }
  return { main: lines.join('\n') + '\n', folders };
}

export function renderIndex(entries: FileEntry[], notes: string[]): string {
  return renderIndexParts(entries, notes).main;
}
