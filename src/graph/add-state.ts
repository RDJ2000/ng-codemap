/**
 * Adds state to the graph: who writes each signal, subject or field, and the subscriptions and effects
 * a change runs.
 *   method / template event / callback --writes--> field --listens--> subscription --writes--> field
 * Effects already appear as `effect@L<n>` members fed by what they read; here they get their writes.
 */
import type { FileEntry } from '../core/types.js';
import { buildState, type StateListenerInfo, type StateModel, type StateWriteInfo } from '../state-trace.js';
import type { GraphNote } from './build-graph.js';
import type { GraphWriter } from './add-forms.js';

export function addState(entries: FileEntry[], graph: GraphWriter): void {
  for (const model of buildState(entries)) addModel(model, graph);
}

const note = (w: StateWriteInfo): GraphNote => {
  const via = w.context.via;
  const where = via?.kind === 'template' ? `template ${via.label}` : w.context.member;
  const by = w.by ? `${w.by}.` : '';
  return {
    text: `L${w.line} ${w.op}${w.value ? ` ${w.value}` : ''} in ${via?.kind === 'template' && w.by ? `${w.by} ` : by}${where}${w.condition ? ` ${w.condition}` : ''}${w.after ? ` after: ${w.after.join('; ')}` : ''}`,
    file: w.file,
    line: w.line,
  };
};

function addModel(model: StateModel, graph: GraphWriter): void {
  /** Subscriptions are shared by the subscribing class and the class it subscribes to: keyed by place. */
  const listenerNode = (l: StateListenerInfo): string | undefined => {
    if (l.kind === 'effect') return graph.member(l.file, l.owner, `effect@L${l.line}`);
    return graph.add({
      id: `state-listener:${l.file}:${l.line}`,
      kind: 'listener',
      label: `${l.by ?? l.owner}: ${l.targets[0]}.subscribe`,
      sub: l.by ?? l.owner,
      file: l.file,
      line: l.line,
      end: l.end,
      notes: [{ text: `set up in ${l.context.member}${l.operators.length ? ` |> ${l.operators.join(',')}` : ''}`, file: l.file, line: l.line }],
    });
  };

  for (const field of model.fields) {
    const id = graph.member(field.file, field.owner, field.name);
    if (!id) continue;
    const writes = model.writes.filter((w) => w.target === field.name);
    if (writes.length) graph.annotate(id, writes.map(note));

    for (const w of writes) {
      const via = w.context.via;
      let from: string | undefined;
      if (via?.kind === 'template') {
        from = graph.add({
          id: `event:${w.file}:${via.line}:${via.label}:${field.name}`,
          kind: 'event',
          label: `${via.label} ${w.by ? `${model.owner}.` : ''}${field.name}`,
          sub: w.by ?? model.owner,
          file: w.file,
          line: via.line,
        });
      } else if (via?.kind === 'listener' && !w.by) {
        for (const key of via.ids) {
          const l = model.listeners[key];
          if (l) graph.link(listenerNode(l), id, 'writes');
        }
        continue;
      } else {
        from = graph.member(w.file, w.owner, w.context.member);
      }
      graph.link(from, id, 'writes');
    }

    for (const l of model.listeners.filter((x) => x.targets.includes(field.name))) {
      // Effects are already fed by what they read.
      if (l.kind === 'subscribe') graph.link(id, listenerNode(l), 'listens');
    }
  }

  for (const l of model.listeners) {
    if (l.kind !== 'subscribe' || l.by) continue;
    graph.link(graph.member(l.file, l.owner, l.context.member), listenerNode(l), 'subscribes');
  }
}
