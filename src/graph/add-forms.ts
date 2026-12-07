/**
 * Adds reactive forms to the graph: controls, and the callbacks that listen to them.
 *   method --changes--> control --listens--> valueChanges callback --changes--> control
 * Subscribing is not a flow link, so the hook that subscribed is not drawn as the cause of what the
 * callback does.
 */
import type { FormContext } from '../core/form-types.js';
import type { FileEntry } from '../core/types.js';
import {
  affects, buildForms, controlName, EMITTING, findLoops, traceControl, userInputs, type FormModel, type ModelOp, type Origin,
} from '../trace.js';
import type { GraphLink, GraphNode, GraphNote, LinkKind } from './build-graph.js';

export interface GraphWriter {
  add(node: GraphNode): string;
  link(from: string | undefined, to: string | undefined, kind: LinkKind, extra?: Partial<GraphLink>): void;
  member(file: string, owner: string, name: string): string | undefined;
  unlink(from: string | undefined, to: string | undefined, kind: LinkKind): void;
  /** Adds detail lines to a node that already exists. */
  annotate(id: string, notes: GraphNote[]): void;
}

export function addForms(entries: FileEntry[], graph: GraphWriter): void {
  for (const model of buildForms(entries)) addModel(model, graph);
}

const note = (model: FormModel, op: ModelOp, target: boolean): GraphNote => {
  const via = op.context.via;
  const where = op.origin ? `${op.origin.label}${op.origin.at.kind === 'call' ? ` (called in ${op.context.member})` : ''}` : via?.kind === 'template' ? `template ${via.label}` : via?.kind === 'listener' ? `callback set up in ${op.context.member}` : via ? `${op.context.member}, when ${via.label}` : op.context.member;
  return {
    text: `L${op.line} ${op.op}${target ? ` ${controlName(op.ref)}` : ''}${op.maybe ? ' ?' : ''}${op.silent ? ' (emitEvent: false)' : ''} in ${where}${op.condition ? ` ${op.condition}` : ''}${op.after ? ` after: ${op.after.join('; ')}` : ''}${op.file !== model.file ? ` @${op.file}` : ''}`,
    file: op.file,
    line: op.line,
  };
};

function addModel(model: FormModel, graph: GraphWriter): void {
  const listenerId = (key: number) => `listener:${model.file}#${model.owner}:${key}`;
  const member = (file: string, owner: string, name: string) => {
    const declaring = model.members.get(name);
    return graph.member(file, owner, name) ?? (declaring && graph.member(declaring.file, declaring.owner, name));
  };
  /** Where an operation or call starts: its template event or callback, otherwise its method. */
  const sources = (context: FormContext, file: string, owner: string, root = '', origin?: Origin): (string | undefined)[] => {
    const via = context.via;
    if (via?.kind === 'listener') return via.ids.map(listenerId);
    // Code in a service, helper or child component: start at that method (the caller already links to it).
    if (origin && via?.kind !== 'template') return [graph.member(origin.file, origin.owner, origin.member) ?? member(model.file, model.owner, context.member)];
    if (via?.kind !== 'template') return [member(file, owner, context.member)];
    // The same id the template pass uses for `(click)="form.reset()"`, so there is one node per event.
    return [graph.add({ id: `event:${file}:${via.line}:${via.label}:${root}`, kind: 'event', label: `${via.label} ${root}`, sub: model.owner, file, line: via.line })];
  };

  const loops = findLoops(model);
  for (const l of model.listeners) {
    const label = `${controlName(l.ref)}.${l.stream}`;
    const looping = loops.filter((x) => x.includes(`${label} `) || x.endsWith(label));
    graph.add({
      id: listenerId(l.key),
      kind: 'listener',
      label,
      sub: l.origin ? `${model.owner} via ${l.origin.label}` : model.owner,
      file: l.file,
      line: l.line,
      end: l.end,
      notes: [
        { text: `set up in ${l.origin?.label ?? l.context.member}${l.operators.length ? ` |> ${l.operators.join(',')}` : ''}`, file: l.file, line: l.line },
        ...looping.map((x) => ({ text: `Possible loop: ${x}`, file: l.file, line: l.line })),
      ],
    });
    const setup = l.origin ? graph.member(l.origin.file, l.origin.owner, l.origin.member) : member(l.file, l.owner, l.context.member);
    graph.link(setup, listenerId(l.key), 'subscribes');
  }

  const controls = new Map<string, string>();
  for (const control of model.controls) {
    const ref = { root: control.root, path: control.path };
    const direct = model.ops.filter((o) => affects(o, ref) === 'direct');
    const through = model.ops.filter((o) => affects(o, ref) === 'group');
    const own = model.listeners.filter((l) => controlName(l.ref) === controlName(ref));
    const inputs = userInputs(model, control);
    // Controls nothing touches would only be noise.
    if (!direct.length && !own.length && !inputs.length && control.path.length) continue;

    const trace = traceControl(model, control);
    const id = graph.add({
      id: `control:${model.file}#${model.owner}:${controlName(ref)}`,
      kind: 'control',
      label: `${model.owner}.${controlName(ref)}`,
      sub: model.owner,
      file: control.file ?? model.file,
      line: control.line ?? direct[0]?.line ?? own[0]?.line ?? 1,
      notes: [
        ...direct.map((o) => note(model, o, false)),
        ...through.map((o) => note(model, o, true)),
        ...trace.userInput.map((i) => ({ text: `L${i.line} user input${i.uncertain ? ' ?' : ''}`, file: i.file, line: i.line })),
      ],
    });
    controls.set(controlName(ref), id);

    // One link per source; it stops there when none of its operations makes a listener run.
    const bySource = new Map<string, ModelOp[]>();
    // Group operations count too: `form.reset()` is one of the things that changes this control.
    for (const op of [...direct, ...through]) {
      for (const source of sources(op.context, op.file, op.owner, op.ref.root, op.origin)) {
        if (source) bySource.set(source, [...(bySource.get(source) ?? []), op]);
      }
    }
    for (const [source, ops] of bySource) {
      const silent = !ops.some((o) => !o.silent && (EMITTING.has(o.op) || o.op === 'setErrors'));
      graph.link(source, id, 'changes', {
        label: [...new Set(ops.map((o) => o.op))].join(', '),
        ...(silent ? { stop: true } : {}),
        ...(ops.every((o) => o.maybe || o.ref.path.includes('?')) ? { uncertain: true } : {}),
      });
    }

    for (const input of inputs) {
      const event = graph.add({
        id: `input:${input.file}:${input.line}:${controlName(ref)}`,
        kind: 'event',
        label: `user input ${controlName(ref)}`,
        sub: model.owner,
        file: input.file,
        line: input.line,
      });
      graph.link(event, id, 'changes', input.uncertain ? { uncertain: true } : {});
    }
  }

  // A control's change is heard by its own listeners and by those on the groups above it.
  for (const [name, id] of controls) {
    for (const l of model.listeners) {
      const listened = controlName(l.ref);
      if (name === listened || name.startsWith(`${listened}.`)) graph.link(id, listenerId(l.key), 'listens');
    }
  }

  // A call written inside a callback is made by the listener, not by the method that subscribed.
  const direct = new Set(model.calls.filter((c) => c.context.via?.kind !== 'listener').map((c) => `${c.context.member}>${c.to}`));
  for (const call of model.calls) {
    if (call.context.via?.kind !== 'listener') continue;
    const to = member(call.file, call.owner, call.to);
    for (const source of sources(call.context, call.file, call.owner)) graph.link(source, to, 'calls');
    if (!direct.has(`${call.context.member}>${call.to}`)) graph.unlink(member(call.file, call.owner, call.context.member), to, 'calls');
  }
}
