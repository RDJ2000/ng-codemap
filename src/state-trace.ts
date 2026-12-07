/**
 * The same questions as form tracing, for signals, subjects and plain fields: what changes a field,
 * what makes that code run, and what runs because it changed (computed signals, effects, subscriptions).
 * Pure functions, no Node dependencies.
 */
import type { FormContext } from './core/form-types.js';
import type { ClassState, StateListener, StateWrite } from './core/state-types.js';
import type { FileEntry } from './core/types.js';
import { causeLines, causesFor, causesOf, layoutDoc, MARKER, summaryTable, type Cause, type FlowModel, type FormsDoc, type Located, type Member } from './trace.js';

export interface StateFieldInfo {
  name: string;
  kind: string;
  file: string;
  owner: string;
  line: number;
  end: number;
}

export type StateWriteInfo = StateWrite & Located & {
  /** Set when another class or a parent template writes: its name. */
  by?: string;
  /** Precomputed for writes from other classes, in their terms. */
  causes?: Cause[];
};

export type StateListenerInfo = StateListener & Located & {
  key: number;
  label: string;
  /** Set when another class subscribes: its name. */
  by?: string;
  causes?: Cause[];
  /** Fields the callback writes, for listeners in other classes (named `Class.field`). */
  writesElsewhere?: string[];
};

export interface StateModel extends FlowModel {
  file: string;
  owner: string;
  fields: StateFieldInfo[];
  writes: StateWriteInfo[];
  listeners: StateListenerInfo[];
  calls: (ClassState['calls'][number] & Located)[];
  members: Map<string, Member>;
  events: { member: string; name: string; file: string; line: number }[];
  external: Map<string, Cause[]>;
  /** Field -> members that read it (`Other.member` for other classes). */
  reads: Map<string, string[]>;
  /** Field -> template lines that read it. */
  templateReads: Map<string, { file: string; line: number }[]>;
  /** computed / linkedSignal / toSignal members and what they are derived from. */
  derived: { name: string; kind: string; deps: string[]; line: number; end: number }[];
}

const stripType = (s: string) => s.replace(/<.*$/, '');

/** A minimal flow model for any class, from the call and template edges every build has. */
function basicFlow(entry: FileEntry, owner: string): FlowModel {
  const members = new Map<string, Member>();
  for (const s of entry.symbols) {
    if (s.owner === owner && !members.has(s.name)) members.set(s.name, { file: entry.file, owner, start: s.start, end: s.end, kind: s.kind, detail: s.detail });
  }
  const prefix = `${owner}.`;
  const calls = entry.edges
    .filter((x) => x.kind === 'call' && x.from.startsWith(prefix) && x.to.startsWith(prefix))
    .map((x) => ({ to: x.to.slice(prefix.length), context: { member: x.from.slice(prefix.length) } }));
  const events = entry.templates
    .filter((t) => t.owner === owner)
    .flatMap((t) => t.edges.filter((x) => x.kind === 'event' && !x.via).map((x) => ({ member: x.to.split('.')[1]!, name: x.from, file: t.file, line: x.line })));
  return { members, calls, events, listeners: [] };
}

/** "(click) template L3" in another class -> "ReportsComponent: (click) template L3". */
const prefixed = (owner: string, causes: Cause[]): Cause[] =>
  causes.map((c) => ({ trigger: `${owner}: ${c.trigger}`, through: c.through.map((s) => ({ member: `${owner}.${s.member}`, line: s.line })) }));

/** One model per class that declares, inherits or writes state. */
export function buildState(entries: FileEntry[]): StateModel[] {
  const byFile = new Map(entries.map((e) => [e.file, e]));
  const lineage = (file: string, owner: string) => {
    const chain: { entry: FileEntry; owner: string }[] = [];
    let entry = byFile.get(file);
    let name: string | undefined = owner;
    while (entry && name && !chain.some((c) => c.entry === entry && c.owner === name)) {
      chain.push({ entry, owner: name });
      const base: FileEntry['edges'][number] | undefined = entry.edges.find((x) => x.kind === 'extends' && x.from === name);
      name = base && stripType(base.to);
      entry = base?.toFile ? byFile.get(base.toFile) : undefined;
    }
    return chain;
  };
  const extended = new Set(
    entries.flatMap((e) => e.edges.filter((x) => x.kind === 'extends' && x.toFile).map((x) => `${x.toFile}#${stripType(x.to)}`)),
  );

  const models: StateModel[] = [];
  const outgoing: { model: StateModel; write?: StateWriteInfo; listener?: StateListenerInfo; at: Located }[] = [];
  for (const entry of entries) {
    for (const symbol of entry.symbols.filter((s) => s.kind === 'class')) {
      if (extended.has(`${entry.file}#${symbol.name}`) && !entry.meta.some((m) => m.className === symbol.name)) continue;
      const chain = lineage(entry.file, symbol.name);
      if (!chain.some((c) => c.entry.state?.some((s) => s.owner === c.owner))) continue;
      const model: StateModel = {
        file: entry.file, owner: symbol.name, fields: [], writes: [], listeners: [], calls: [], members: new Map(), events: [],
        external: new Map(), reads: new Map(), templateReads: new Map(), derived: [],
      };
      for (const c of chain) {
        for (const s of c.entry.symbols) {
          if (s.owner !== c.owner) continue;
          if (!model.members.has(s.name)) model.members.set(s.name, { file: c.entry.file, owner: c.owner, start: s.start, end: s.end, kind: s.kind, detail: s.detail });
          if (s.deps?.length && s.detail !== 'effect' && !model.derived.some((d) => d.name === s.name)) {
            model.derived.push({ name: s.name, kind: (s.detail ?? '').split('(')[0]!, deps: s.deps, line: s.start, end: s.end });
          }
        }
        const state = c.entry.state?.find((s) => s.owner === c.owner);
        if (!state) continue;
        const at = { file: c.entry.file, owner: c.owner };
        for (const f of state.fields) if (!model.fields.some((x) => x.name === f.name)) model.fields.push({ ...f, ...at });
        const keys = new Map<number, number>();
        for (const l of state.listeners) {
          const key = model.listeners.length;
          keys.set(l.id, key);
          const label = l.kind === 'effect' ? `effect L${l.line}` : `${l.type ? `${l.type}.` : ''}${l.targets[0]}.subscribe`;
          const info: StateListenerInfo = { ...l, ...at, key, label };
          if (l.type) outgoing.push({ model, listener: info, at });
          model.listeners.push(info);
        }
        const context = (x: FormContext): FormContext =>
          x.via?.kind === 'listener'
            ? { member: x.member, via: { kind: 'listener', ids: x.via.ids.flatMap((id) => (keys.has(id) ? [keys.get(id)!] : [])) } }
            : x;
        for (const l of model.listeners) if (l.file === at.file && l.owner === at.owner) l.context = context(l.context);
        for (const w of state.writes) {
          const info: StateWriteInfo = { ...w, ...at, context: context(w.context) };
          if (w.type) outgoing.push({ model, write: info, at });
          else model.writes.push(info);
        }
        for (const call of state.calls) model.calls.push({ ...call, ...at, context: context(call.context) });
        for (const [field, members] of Object.entries(state.reads)) model.reads.set(field, [...new Set([...(model.reads.get(field) ?? []), ...members])]);
      }
      const names = new Set(model.fields.map((f) => f.name));
      for (const c of chain) {
        for (const t of c.entry.templates.filter((x) => x.owner === c.owner)) {
          if (c.owner !== symbol.name && entry.templates.some((x) => x.owner === symbol.name)) continue;
          for (const x of t.edges) {
            if (x.kind === 'event' && !x.via) model.events.push({ member: x.to.split('.')[1]!, name: x.from, file: t.file, line: x.line });
          }
          for (const x of t.otherEvents ?? []) {
            if (model.members.has(x.member)) model.events.push({ member: x.member, name: x.name, file: t.file, line: x.line });
          }
          for (const s of t.stateStatements ?? []) {
            if (!names.has(s.target)) continue;
            model.writes.push({
              target: s.target, op: s.op, ...(s.value ? { value: s.value } : {}), line: s.line, file: t.file, owner: c.owner,
              context: { member: 'template', via: { kind: 'template', label: s.event, line: s.line } },
            });
          }
          for (const [name, lines] of Object.entries({ ...t.otherReads, ...t.reads })) {
            if (!names.has(name)) continue;
            model.templateReads.set(name, [...(model.templateReads.get(name) ?? []), ...lines.map((line) => ({ file: t.file, line }))]);
          }
        }
      }
      models.push(model);
    }
  }

  const find = (file: string | undefined, owner: string) => models.find((m) => m.owner === owner && (m.file === file || lineageHas(m, file)));
  const lineageHas = (m: StateModel, file: string | undefined) => !!file && m.fields.some((f) => f.file === file);
  /** The file a class injects `type` from, from the linked `inject` edges. */
  const injectedFile = (at: Located, type: string) =>
    byFile.get(at.file)?.edges.find((x) => x.kind === 'inject' && x.from === at.owner && stripType(x.to) === type)?.toFile;
  const flows = new Map<string, FlowModel>();
  /** Causes of code in another class, in that class's terms. */
  const causesIn = (file: string, owner: string, context: FormContext): Cause[] => {
    const own = models.find((m) => m.owner === owner && m.file === file);
    if (own) return prefixed(owner, causesFor(own, context));
    const key = `${file}#${owner}`;
    if (!flows.has(key)) flows.set(key, byFile.has(file) ? basicFlow(byFile.get(file)!, owner) : { members: new Map(), calls: [], events: [], listeners: [] });
    return prefixed(owner, causesFor(flows.get(key)!, context));
  };

  // ---- writes and subscriptions from other classes ----
  for (const { model, write, listener, at } of outgoing) {
    const type = (write?.type ?? listener?.type)!;
    const target = find(injectedFile(at, type), type);
    if (!target) continue;
    if (write) {
      target.writes.push({ ...write, by: model.owner, causes: causesIn(model.file, model.owner, write.context) });
    } else if (listener) {
      const key = target.listeners.length;
      const writes = writesRunBy(model, listener.key);
      target.listeners.push({
        ...listener, key, by: model.owner, label: `${model.owner} ${listener.targets[0]}.subscribe`,
        causes: causesIn(model.file, model.owner, listener.context),
        writesElsewhere: [...new Set(writes.map((w) => `${model.owner}.${w.target}`))],
      });
    }
  }

  // ---- parent templates binding inputs, other classes calling methods and reading fields ----
  for (const e of entries) {
    for (const t of e.templates) {
      // `(click)="auth.logout()"`: another class's template calls a method here.
      for (const x of t.edges) {
        if (x.kind !== 'event' || !x.via || !x.toFile) continue;
        const [type, member] = (x.toName ?? x.to).split('.') as [string, string | undefined];
        const target = models.find((m) => m.owner === type && m.file === x.toFile) ?? models.find((m) => m.owner === type && lineageHas(m, x.toFile));
        if (!target || !member || type === t.owner) continue;
        target.external.set(member, [...(target.external.get(member) ?? []), { trigger: `${t.owner}: ${x.from} template L${x.line}`, through: [] }]);
      }
      for (const x of t.edges) {
        if (x.kind !== 'child-bind' || !x.from.startsWith('[') || !x.toName || !x.toFile) continue;
        const [childOwner, input] = x.toName.split('.') as [string, string];
        const child = models.find((m) => m.owner === childOwner && m.file === x.toFile);
        if (!child?.fields.some((f) => f.name === input)) continue;
        child.writes.push({
          target: input, op: 'bound', ...(x.detail ? { value: x.detail } : {}), line: x.line, file: t.file, owner: t.owner, by: t.owner,
          context: { member: 'template', via: { kind: 'template', label: x.from, line: x.line } },
          causes: [{ trigger: `${t.owner} template ${x.from} L${x.line}, when its value changes`, through: [] }],
        });
      }
    }
    for (const x of e.edges) {
      if (x.kind !== 'call' || !x.toFile) continue;
      const [type, member] = (x.toName ?? x.to).split('.') as [string, string | undefined];
      const [owner, from] = x.from.split('.') as [string, string | undefined];
      if (!member || !from || owner === type) continue;
      const target = models.find((m) => m.owner === type && m.file === x.toFile) ?? models.find((m) => m.owner === type && lineageHas(m, x.toFile));
      if (!target) continue;
      if (target.fields.some((f) => f.name === member)) {
        target.reads.set(member, [...new Set([...(target.reads.get(member) ?? []), `${owner}.${from}`])]);
      } else {
        const causes = causesIn(e.file, owner, { member: from });
        target.external.set(member, [...(target.external.get(member) ?? []), ...(causes.length ? causes : [{ trigger: `${owner}.${from}`, through: [] }])]);
      }
    }
  }
  for (const m of models) m.writes.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file === m.file ? -1 : b.file === m.file ? 1 : a.file.localeCompare(b.file)));
  return models;
}

// ---------- queries ----------

export interface FieldTrace {
  owner: string;
  file: string;
  field: StateFieldInfo;
  changes: { write: StateWriteInfo; causes: Cause[] }[];
  /** For computed signals: what they are derived from. */
  derivedFrom?: string[];
  readBy: { derived: string[]; members: string[]; template: { file: string; line: number }[] };
  listeners: { listener: StateListenerInfo; causes: Cause[] }[];
  /** What a change sets off, one line per step, nearest first. */
  runs: string[];
  loops: string[];
}

const MAX_RUNS = 25;

/** Writes a listener makes: in its callbacks, and in the methods those callbacks call. */
function writesRunBy(model: StateModel, key: number): StateWriteInfo[] {
  const inListener = (c: FormContext) => c.via?.kind === 'listener' && c.via.ids.includes(key);
  const members = new Set(model.calls.filter((c) => inListener(c.context)).map((c) => c.to));
  for (const m of members) for (const c of model.calls) if (c.context.member === m && !c.context.via) members.add(c.to);
  return model.writes.filter((w) => !w.by && (inListener(w.context) || (!w.context.via && members.has(w.context.member))));
}

/** Follows a change through computed signals, effects and subscriptions. */
function cascade(model: StateModel, start: string): { runs: string[]; loops: string[] } {
  const runs: string[] = [];
  const loops: string[] = [];
  const queue: { name: string; path: string[]; depth: number }[] = [{ name: start, path: [start], depth: 0 }];
  const seen = new Set<string>([start]);
  const indent = (depth: number) => '  '.repeat(depth);
  for (let i = 0; i < queue.length && runs.length < MAX_RUNS; i++) {
    const { name, path, depth } = queue[i]!;
    const next = (field: string, line: string) => {
      runs.push(`${indent(depth)}${line}`);
      if (field === start) loops.push(`${[...path, field].join(' → ')}`);
      else if (!seen.has(field) && depth < 6) {
        seen.add(field);
        queue.push({ name: field, path: [...path, field], depth: depth + 1 });
      }
    };
    for (const d of model.derived.filter((x) => x.deps.includes(name))) next(d.name, `${d.name} (${d.kind}) L${d.line}`);
    for (const l of model.listeners.filter((x) => x.targets.includes(name))) {
      const writes = writesRunBy(model, l.key);
      const targets = [...new Set([...writes.map((w) => w.target), ...(l.writesElsewhere ?? [])])];
      const label = `${l.label}${l.by || l.kind === 'effect' ? '' : ` L${l.line}`} in ${l.context.member}`;
      runs.push(`${indent(depth)}${label}${targets.length ? ` → writes ${targets.join(', ')}` : ''}`);
      for (const t of targets) {
        if (t === start) loops.push([...path, l.label, t].join(' → '));
        else if (!t.includes('.') && !seen.has(t) && depth < 6) {
          seen.add(t);
          queue.push({ name: t, path: [...path, l.label, t], depth: depth + 1 });
        }
      }
    }
  }
  if (runs.length >= MAX_RUNS) runs.push('… more');
  return { runs, loops };
}

export function traceField(model: StateModel, field: StateFieldInfo): FieldTrace {
  const name = field.name;
  const derivedFrom = model.derived.find((d) => d.name === name)?.deps;
  const { runs, loops } = cascade(model, name);
  return {
    owner: model.owner,
    file: model.file,
    field,
    changes: model.writes.filter((w) => w.target === name).map((write) => ({ write, causes: write.causes ?? causesFor(model, write.context) })),
    ...(derivedFrom ? { derivedFrom } : {}),
    readBy: {
      derived: model.derived.filter((d) => d.deps.includes(name)).map((d) => `${d.name} L${d.line}`),
      members: (model.reads.get(name) ?? []).filter((m) => !model.derived.some((d) => d.name === m)),
      template: model.templateReads.get(name) ?? [],
    },
    listeners: model.listeners.filter((l) => l.targets.includes(name)).map((listener) => ({
      listener,
      causes: listener.causes ?? causesOf(model, listener.context.member),
    })),
    runs,
    loops,
  };
}

/** Fields matching `Class.field` or `field`. */
export function findFields(models: StateModel[], query: string): { model: StateModel; field: StateFieldInfo }[] {
  const [first, second] = query.split('.');
  const all = models.flatMap((model) => model.fields.map((field) => ({ model, field })));
  if (second !== undefined) return all.filter((x) => x.model.owner === first && x.field.name === second);
  return all.filter((x) => x.field.name === first);
}

// ---------- text ----------

function writeLines(model: StateModel, { write: w, causes }: { write: StateWriteInfo; causes: Cause[] }): string[] {
  const member = model.members.get(w.context.member);
  const flags = [w.condition ? ` ${w.condition}` : '', w.after ? `  after: ${w.after.join('; ')}` : ''].join('');
  const value = w.value ? ` ${w.value}` : '';
  const elsewhere = w.file !== model.file ? ` @${w.file}` : '';
  const head = `  L${w.line} ${w.op}${value}${flags}${elsewhere}`;
  const via = w.context.via;
  if (via?.kind === 'template') {
    return [head, `${MARKER}in ${w.by ? `${w.by} ` : ''}template ${via.label}`, ...(w.by ? causeLines(causes, '') : [])];
  }
  if (w.by) return [head, `${MARKER}in ${w.by}.${w.context.member}`, ...causeLines(causes, '')];
  if (!via) return [head, `${MARKER}in ${w.context.member}${member ? ` L${member.start}` : ''}`, ...causeLines(causes, w.context.member)];
  const label = via.kind === 'listener'
    ? `${via.ids.map((id) => model.listeners[id]?.label).filter(Boolean).join(' / ')} callback`
    : via.kind === 'async' ? `callback when ${via.label}` : via.label;
  return [
    head,
    `${MARKER}in ${label}${via.kind === 'listener' ? '' : ` (L${via.line})`}, set up in ${w.context.member}${member ? ` L${member.start}` : ''}`,
    ...causeLines(causesOf(model, w.context.member), w.context.member),
  ];
}

const shortList = (items: string[], max = 12) => (items.length > max ? `${items.slice(0, max).join(', ')}, … +${items.length - max}` : items.join(', '));

export function renderFieldTrace(model: StateModel, t: FieldTrace): string {
  const f = t.field;
  const out = [`${t.owner}.${f.name}  (${f.kind}, ${f.file} L${f.line})`];
  if (t.derivedFrom) out.push(`Derived from: ${t.derivedFrom.join(', ')}`);
  out.push('Changed by');
  if (t.changes.length) out.push(...t.changes.flatMap((c) => writeLines(model, c)));
  else out.push(t.derivedFrom ? '  only through what it is derived from' : '  no change found');
  const reads = t.readBy;
  if (reads.derived.length || reads.members.length || reads.template.length) {
    out.push('Read by');
    if (reads.derived.length) out.push(`  derived: ${shortList(reads.derived)}`);
    if (reads.members.length) out.push(`  code: ${shortList(reads.members)}`);
    if (reads.template.length) {
      const byFile = new Map<string, number[]>();
      for (const r of reads.template) byFile.set(r.file, [...(byFile.get(r.file) ?? []), r.line]);
      for (const [file, lines] of byFile) out.push(`  template ${file} ${shortList(lines.map((l) => `L${l}`))}`);
    }
  }
  if (t.listeners.length) {
    out.push('Listened to by');
    for (const { listener: l, causes } of t.listeners) {
      const ops = l.operators.length ? ` |> ${l.operators.join(',')}` : '';
      out.push(`  L${l.line}${l.end !== l.line ? `-${l.end}` : ''} ${l.label}${ops}${l.file !== model.file ? ` @${l.file}` : ''}`);
      out.push(`${MARKER}set up in ${l.by ? `${l.by}.` : ''}${l.context.member}`, ...causeLines(causes, l.by ? `${l.by}: ${l.context.member}` : l.context.member));
    }
  }
  if (t.runs.length) out.push('A change here runs', ...t.runs.map((r) => `  ${r}`));
  if (t.loops.length) out.push('Possible loops', ...t.loops.map((l) => `  ${l}`));
  return `${out.join('\n')}\n`;
}

/** One document per file: every state field of its classes that something changes or listens to. */
export function renderStateDoc(models: StateModel[], partLines = 400): FormsDoc {
  const out = [
    `# State in ${models[0]!.file}`,
    '',
    'For each signal, subject or assigned field: what changes it (with line), what makes that code run (`<-`, nearest',
    'first), what reads it and what a change sets off (computed signals, effects, subscriptions).',
    'Static analysis: writes through aliases or other objects are not seen.',
  ];
  const blocks: { title: string; lines: string[]; at: number }[] = [];
  for (const model of models) {
    out.push('', `## ${model.owner}`, `fields: ${shortList(model.fields.map((f) => `${f.name}(${f.kind}) L${f.line}`), 40)}`, ...stateSummary(model));
    for (const field of model.fields) {
      const t = traceField(model, field);
      if (!t.changes.length && !t.listeners.length && !t.runs.length) continue;
      blocks.push({ title: `${model.owner}.${field.name}`, lines: ['', ...`### ${renderFieldTrace(model, t).trimEnd()}`.split('\n')], at: out.length });
    }
  }
  return layoutDoc(out, blocks, partLines, models[0]!.file, 'state');
}

export function stateByFile(entries: FileEntry[]): Map<string, StateModel[]> {
  const out = new Map<string, StateModel[]>();
  for (const model of buildState(entries)) out.set(model.file, [...(out.get(model.file) ?? []), model]);
  return out;
}

/** One row per field that is changed or read: where, how many triggers, how many readers. */
export function stateSummary(model: StateModel): string[] {
  const rows: { text: string; key: number }[] = [];
  for (const f of model.fields) {
    const writes = model.writes.filter((w) => w.target === f.name);
    const triggers = new Set(writes.flatMap((w) => (w.causes ?? causesFor(model, w.context)).map((c) => c.trigger)));
    const readers = (model.reads.get(f.name)?.length ?? 0) + (model.templateReads.get(f.name)?.length ?? 0) +
      model.derived.filter((d) => d.deps.includes(f.name)).length;
    if (!writes.length && !readers) continue;
    rows.push({ text: `| ${f.name} | ${f.kind} | ${writes.length} | ${triggers.size} | ${readers} |`, key: triggers.size * 1000 + writes.length });
  }
  return summaryTable('| field | kind | changed in | triggers | read in |', rows);
}
