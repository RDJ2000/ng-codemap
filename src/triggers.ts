/**
 * The reverse of `trace`: for each trigger (a template event, a lifecycle hook, a listener, an effect),
 * everything it changes, grouped by the methods it goes through. Plus summary tables and hotspots, so a
 * very large component can be read starting from what the user does. Pure functions, no Node dependencies.
 */
import type { FormContext } from './core/form-types.js';
import type { FileEntry } from './core/types.js';
import { buildState, type StateModel, type StateWriteInfo } from './state-trace.js';
import {
  buildForms, causesFor, controlName, fires, layoutDoc,
  type Cause, type FlowModel, type FormModel, type FormsDoc, type ModelOp,
} from './trace.js';

export interface TriggerStep {
  /** Methods from the trigger down to the code, e.g. ["recalc L17"]. */
  chain: string[];
  /** "L19 disable form.total", "L22 status = 'busy'". */
  change: string;
  /** Listeners, effects and derived signals the change sets off. */
  runs: string[];
  file: string;
  line: number;
}

export interface TriggerBlock {
  trigger: string;
  steps: TriggerStep[];
}

export interface ClassTriggers {
  file: string;
  owner: string;
  triggers: TriggerBlock[];
  /** Controls and fields changed by the most triggers. */
  targets: { name: string; triggers: number; sites: number }[];
  /** Methods that change the most controls and fields. */
  methods: { name: string; line?: number; changes: number }[];
}

const MAX_STEPS = 40;

/** Where code runs, as a path from the trigger: callers first, then the member (or callback) itself. */
function chainOf(model: FlowModel, context: FormContext, cause: Cause, extra?: string): string[] {
  const at = (name: string) => {
    const m = model.members.get(name);
    return m ? `${name} L${m.start}` : name;
  };
  const via = context.via;
  // A callback runs in the code that set it up: a service or child method (`extra`) or this member.
  const own = via?.kind === 'template' ? [] : via ? [`${extra ?? context.member} (callback)`] : [at(context.member), ...(extra ? [extra] : [])];
  const chain = [...[...cause.through].reverse().map((s) => (s.line ? `${s.member} L${s.line}` : s.member)), ...own];
  const name = (s: string) => s.split(' ')[0];
  // "ngOnInit" as trigger and first step, or one method twice in a row, says the same thing twice.
  while (chain.length && name(chain[0]!) === name(cause.trigger)) chain.shift();
  return chain.filter((s, i) => i === 0 || name(s) !== name(chain[i - 1]!));
}

const flags = (op: { condition?: string; after?: string[] }) =>
  `${op.condition ? ` ${op.condition}` : ''}${op.after ? `  after: ${op.after.join('; ')}` : ''}`;

function formSteps(model: FormModel): { trigger: string; step: TriggerStep }[] {
  const out: { trigger: string; step: TriggerStep }[] = [];
  for (const op of model.ops) {
    const causes = op.causes ?? causesFor(model, op.context);
    const runs = model.listeners.filter((l) => fires(op, l)).map((l) => `${l.label} L${l.line}`);
    const change = `L${op.line} ${op.op} ${controlName(op.ref)}${op.maybe ? ' ?' : ''}${op.silent ? ' (emitEvent: false)' : ''}${flags(op)}${op.file !== model.file ? ` @${op.file}` : ''}`;
    for (const cause of causes) {
      out.push({ trigger: cause.trigger, step: { chain: chainOf(model, op.context, cause, op.origin?.label), change, runs, file: op.file, line: op.line } });
    }
  }
  return out;
}

/** A write this class makes, with the model whose field it changes. */
type OwnWrite = StateWriteInfo & { label: string; into: StateModel };

function stateSteps(model: StateModel, writes: OwnWrite[]): { trigger: string; step: TriggerStep }[] {
  const out: { trigger: string; step: TriggerStep }[] = [];
  for (const w of writes) {
    const target = w.into;
    const runs = target
      ? [
          ...target.derived.filter((d) => d.deps.includes(w.target)).map((d) => `${d.name} (${d.kind}) L${d.line}`),
          ...target.listeners.filter((l) => l.targets.includes(w.target)).map((l) => `${l.label}${l.kind === 'effect' ? '' : ` L${l.line}`}`),
        ]
      : [];
    const change = `L${w.line} ${w.label} ${w.op}${w.value ? ` ${w.value}` : ''}${flags(w)}${w.file !== model.file ? ` @${w.file}` : ''}`;
    for (const cause of causesFor(model, w.context)) {
      out.push({ trigger: cause.trigger, step: { chain: chainOf(model, w.context, cause), change, runs, file: w.file, line: w.line } });
    }
  }
  return out;
}

/** Triggers, summary and hotspots for every class that has forms or state. */
export function buildTriggers(entries: FileEntry[]): ClassTriggers[] {
  const forms = buildForms(entries);
  const states = buildState(entries);
  const out: ClassTriggers[] = [];
  const keys = new Set([...forms, ...states].map((m) => `${m.file}#${m.owner}`));
  for (const key of keys) {
    const [file, owner] = key.split('#') as [string, string];
    const form = forms.find((m) => m.file === file && m.owner === owner);
    const state = states.find((m) => m.file === file && m.owner === owner);
    const steps: { trigger: string; step: TriggerStep }[] = [];
    if (form) steps.push(...formSteps(form));
    if (state) {
      // Own fields, plus writes this class makes to other classes' state (those live in the other model).
      const writes: OwnWrite[] = [];
      for (const m of states) {
        for (const w of m.writes) {
          const mine = m === state ? !w.by : w.by === owner && !w.context.via?.kind?.startsWith('template') && w.owner === owner;
          if (!mine) continue;
          const label = m === state ? w.target : `${m.owner}.${w.target}`;
          writes.push({ ...w, label, into: m });
        }
      }
      steps.push(...stateSteps(state, writes));
    }
    if (!steps.length) continue;

    const byTrigger = new Map<string, TriggerStep[]>();
    for (const { trigger, step } of steps) byTrigger.set(trigger, [...(byTrigger.get(trigger) ?? []), step]);
    const triggers = [...byTrigger].map(([trigger, list]) => ({
      trigger,
      steps: list.sort((a, b) => a.chain.join('>').localeCompare(b.chain.join('>')) || (a.file === b.file ? a.line - b.line : a.file.localeCompare(b.file))),
    }));
    // Events users cause first, then lifecycle, then listeners and the rest; each by the number of changes.
    const rank = (t: string) => (/^\(|^\[|template/.test(t) ? 0 : /^(ngOn|ngAfter|constructor)/.test(t) ? 1 : 2);
    triggers.sort((a, b) => rank(a.trigger) - rank(b.trigger) || b.steps.length - a.steps.length || a.trigger.localeCompare(b.trigger));

    // ---- hotspots ----
    const targetTriggers = new Map<string, { triggers: Set<string>; sites: Set<string> }>();
    const methodTargets = new Map<string, Set<string>>();
    const note = (target: string, trigger: string, site: string, member?: string) => {
      const t = targetTriggers.get(target) ?? { triggers: new Set(), sites: new Set() };
      t.triggers.add(trigger);
      t.sites.add(site);
      targetTriggers.set(target, t);
      if (member) methodTargets.set(member, new Set([...(methodTargets.get(member) ?? []), target]));
    };
    for (const op of form?.ops ?? []) {
      const member = op.context.via ? undefined : op.origin?.label ?? op.context.member;
      for (const c of op.causes ?? causesFor(form!, op.context)) note(controlName(op.ref), c.trigger, `${op.file}:${op.line}`, member);
    }
    if (state) {
      for (const w of state.writes.filter((x) => !x.by)) {
        for (const c of causesFor(state, w.context)) note(w.target, c.trigger, `${w.file}:${w.line}`, w.context.via ? undefined : w.context.member);
      }
    }
    const members = form?.members ?? state?.members;
    out.push({
      file,
      owner,
      triggers,
      targets: [...targetTriggers]
        .map(([name, t]) => ({ name, triggers: t.triggers.size, sites: t.sites.size }))
        .filter((t) => t.triggers > 1 || t.sites > 2)
        .sort((a, b) => b.triggers - a.triggers || b.sites - a.sites || a.name.localeCompare(b.name))
        .slice(0, 10),
      methods: [...methodTargets]
        .map(([name, t]) => ({ name, line: members?.get(name)?.start, changes: t.size }))
        .filter((m) => m.changes > 2)
        .sort((a, b) => b.changes - a.changes || a.name.localeCompare(b.name))
        .slice(0, 10),
    });
  }
  return out;
}

// ---------- text ----------

/** Steps as an indented tree: shared methods are written once. */
function stepLines(steps: TriggerStep[]): string[] {
  const out: string[] = [];
  let previous: string[] = [];
  for (const step of steps.slice(0, MAX_STEPS)) {
    let same = 0;
    while (same < step.chain.length && same < previous.length && step.chain[same] === previous[same]) same++;
    step.chain.slice(same).forEach((m, i) => out.push(`${'  '.repeat(same + i + 1)}${m}`));
    const depth = step.chain.length + 1;
    out.push(`${'  '.repeat(depth)}${step.change}`);
    for (const r of step.runs) out.push(`${'  '.repeat(depth + 1)}→ runs ${r}`);
    previous = step.chain;
  }
  if (steps.length > MAX_STEPS) out.push(`  … +${steps.length - MAX_STEPS} more changes`);
  return out;
}

export function renderTriggerBlock(block: TriggerBlock): string {
  return [`${block.trigger}`, ...stepLines(block.steps)].join('\n');
}

export function renderHotspots(c: ClassTriggers): string[] {
  const out: string[] = [];
  if (c.targets.length) {
    out.push('Changed by the most triggers:');
    out.push(...c.targets.map((t) => `- ${t.name}: ${t.triggers} triggers, ${t.sites} place${t.sites === 1 ? '' : 's'}`));
  }
  if (c.methods.length) {
    out.push('Methods that change the most controls and fields:');
    out.push(...c.methods.map((m) => `- ${m.name}${m.line ? ` L${m.line}` : ''}: ${m.changes}`));
  }
  return out;
}

/** One document per file: what each trigger changes, with hotspots first. */
export function renderTriggersDoc(classes: ClassTriggers[], partLines = 400): FormsDoc {
  const out = [
    `# Triggers in ${classes[0]!.file}`,
    '',
    'For each event, lifecycle hook, listener or effect: the methods it goes through and every form control or',
    'state field it changes, with line. `→ runs` names what that change sets off. Static analysis: `?` marks a',
    'match that syntax cannot settle.',
  ];
  const blocks: { title: string; lines: string[]; at: number }[] = [];
  for (const c of classes) {
    out.push('', `## ${c.owner}`);
    const hot = renderHotspots(c);
    if (hot.length) out.push('', '### Hotspots', ...hot);
    for (const t of c.triggers) {
      blocks.push({ title: `${c.owner}: ${t.trigger}`, lines: ['', `### ${renderTriggerBlock(t)}`], at: out.length });
    }
  }
  return layoutDoc(out, blocks.map((b) => ({ ...b, lines: b.lines.flatMap((l) => l.split('\n')) })), partLines, classes[0]!.file, 'triggers');
}

/** Blocks for one class whose trigger or chain mentions `filter` (all when it is empty). */
export function findTriggers(c: ClassTriggers, filter: string): TriggerBlock[] {
  if (!filter) return c.triggers;
  const f = filter.toLowerCase();
  return c.triggers.filter((t) => t.trigger.toLowerCase().includes(f) || t.steps.some((s) => s.chain.some((m) => m.toLowerCase().split(' ')[0] === f)));
}

export function triggersByFile(entries: FileEntry[]): Map<string, ClassTriggers[]> {
  const out = new Map<string, ClassTriggers[]>();
  for (const c of buildTriggers(entries)) out.set(c.file, [...(out.get(c.file) ?? []), c]);
  return out;
}
