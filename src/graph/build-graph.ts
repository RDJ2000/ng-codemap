import type { CodeSymbol, FileEntry } from '../core/types.js';
import { addForms } from './add-forms.js';
import { addState } from './add-state.js';

export type NodeKind =
  | 'route'
  | 'component'
  | 'directive'
  | 'pipe'
  | 'service'
  | 'class'
  | 'guard'
  | 'event'
  | 'method'
  | 'function'
  | 'state'
  | 'action'
  | 'effect'
  | 'reducer'
  | 'selector'
  | 'endpoint'
  | 'control'
  | 'listener';

export type LinkKind =
  // structure
  | 'renders'
  | 'nests'
  | 'guards'
  | 'injects'
  | 'subscribes'
  // flow: cause -> consequence
  | 'handles'
  | 'emits'
  | 'calls'
  | 'writes'
  | 'feeds'
  | 'dispatches'
  | 'triggers'
  | 'reduces'
  | 'selects'
  | 'requests'
  | 'changes'
  | 'listens';

export const FLOW_KINDS: LinkKind[] = [
  'handles',
  'emits',
  'calls',
  'writes',
  'feeds',
  'dispatches',
  'triggers',
  'reduces',
  'selects',
  'requests',
  'changes',
  'listens',
];

export interface GraphNode {
  id: string;
  kind: NodeKind;
  label: string;
  /** Secondary line: owning class, selector, lazy marker... */
  sub?: string;
  file?: string;
  line?: number;
  end?: number;
  /** Form controls and listeners: one line per operation, shown in the details panel. */
  notes?: GraphNote[];
}

export interface GraphNote {
  text: string;
  file: string;
  line: number;
}

export interface GraphLink {
  from: string;
  to: string;
  kind: LinkKind;
  label?: string;
  /** Matched with incomplete information (shown dashed). */
  uncertain?: boolean;
  /** The target is affected but passes nothing on, e.g. `setValue(x, { emitEvent: false })`. */
  stop?: boolean;
}

export interface Graph {
  nodes: GraphNode[];
  links: GraphLink[];
}

const OUTPUT_DETAILS = new Set(['output', '@Output']);
const GUARD_DETAILS = new Set(['guard', 'resolver', 'interceptor']);

interface MemberRef {
  entry: FileEntry;
  sym: CodeSymbol;
}

/**
 * Joins the per-file facts into one graph whose flow links form continuous chains, e.g.
 * click -> method -> (output) parent handler -> dispatch -> effect -> service -> endpoint.
 */
export function buildGraph(entries: FileEntry[]): Graph {
  const nodes = new Map<string, GraphNode>();
  const links = new Map<string, GraphLink>();

  const members = new Map<string, MemberRef>(); // `file#Owner.name`
  const tops = new Map<string, MemberRef>(); // `file#name`
  const topByName = new Map<string, MemberRef[]>();
  const kindOfClass = new Map<string, NodeKind>(); // `file#Class`

  for (const e of entries) {
    for (const s of e.symbols) {
      if (s.owner) {
        const key = `${e.file}#${s.owner}.${s.name}`;
        // A setter and getter share a name; the first one wins.
        if (!members.has(key)) members.set(key, { entry: e, sym: s });
      } else {
        tops.set(`${e.file}#${s.name}`, { entry: e, sym: s });
        topByName.set(s.name, [...(topByName.get(s.name) ?? []), { entry: e, sym: s }]);
      }
      if (s.kind === 'class') {
        const meta = e.meta.find((m) => m.className === s.name);
        const kind: NodeKind = /CanActivate|CanDeactivate|CanMatch|Resolve|HttpInterceptor/.test(s.detail ?? '')
          ? 'guard'
          : meta?.kind === 'Component'
            ? 'component'
            : meta?.kind === 'Directive'
              ? 'directive'
              : meta?.kind === 'Pipe'
                ? 'pipe'
                : meta?.kind === 'Injectable'
                  ? 'service'
                  : 'class';
        kindOfClass.set(`${e.file}#${s.name}`, kind);
      }
    }
  }

  const link = (from: string | undefined, to: string | undefined, kind: LinkKind, extra: Partial<GraphLink> = {}) => {
    if (!from || !to || from === to) return;
    const key = `${kind}|${from}|${to}`;
    if (!links.has(key)) links.set(key, { from, to, kind, ...extra });
  };

  const add = (node: GraphNode): string => {
    if (!nodes.has(node.id)) nodes.set(node.id, node);
    return node.id;
  };

  const memberKind = (s: CodeSymbol): NodeKind => {
    if (s.detail === 'effect') return 'effect';
    return s.kind === 'property' ? 'state' : 'method';
  };

  /** Node for a class member, created on first use. */
  const member = (file: string, owner: string, name: string): string | undefined => {
    const key = `${file}#${owner}.${name}`;
    const ref = members.get(key);
    if (!ref) return undefined;
    return add({
      id: key,
      kind: memberKind(ref.sym),
      label: `${owner}.${name}`,
      sub: ref.sym.detail,
      file,
      line: ref.sym.start,
      end: ref.sym.end,
    });
  };

  /** Node for a top-level symbol (class, function, action, reducer, selector). */
  const top = (file: string, name: string): string | undefined => {
    const key = `${file}#${name}`;
    const ref = tops.get(key);
    if (!ref) return undefined;
    const { sym, entry } = ref;
    const meta = entry.meta.find((m) => m.className === name);
    let kind: NodeKind = kindOfClass.get(key) ?? 'function';
    if (sym.kind !== 'class') {
      if (sym.detail === 'action' || sym.detail === 'actionGroup') kind = 'action';
      else if (sym.detail === 'reducer') kind = 'reducer';
      else if (sym.detail === 'selector' || sym.detail === 'featureSelector') kind = 'selector';
      else if (GUARD_DETAILS.has(sym.detail ?? '')) kind = 'guard';
    }
    return add({ id: key, kind, label: name, sub: meta?.selector ?? sym.detail, file, line: sym.start, end: sym.end });
  };

  const topNamed = (name: string): string | undefined => {
    const found = topByName.get(name);
    return found?.length === 1 ? top(found[0]!.entry.file, name) : undefined;
  };

  /** `Class.member` or `member`-less name declared in `file` (or `fallback`) -> node id. */
  const target = (ref: string, file: string): string | undefined => {
    const dot = ref.indexOf('.');
    if (dot < 0) return top(file, ref);
    return member(file, ref.slice(0, dot), ref.slice(dot + 1));
  };

  /** The `from` of an edge: `Class.member` or a top-level name in the same file. */
  const source = (e: FileEntry, from: string): string | undefined => {
    const dot = from.indexOf('.');
    return dot < 0 ? top(e.file, from) : member(e.file, from.slice(0, dot), from.slice(dot + 1));
  };

  /**
   * NgRx targets: a declaration (`loadTasks`), a group event (`Actions.load`) or a feature selector
   * (`feature.selectX`). Dotted names only exist when the linker located them.
   */
  const ngrx = (x: { to: string; toFile?: string; toRange?: [number, number] }, file: string): string | undefined => {
    if (!x.to.includes('.')) return top(file, x.to);
    if (!x.toFile || !x.toRange) return undefined;
    return add({
      id: `${x.toFile}#${x.to}`,
      kind: x.to.split('.')[1]!.startsWith('select') && tops.get(`${x.toFile}#${x.to.split('.')[0]}`)?.sym.detail?.startsWith('feature') ? 'selector' : 'action',
      label: x.to,
      file: x.toFile,
      line: x.toRange[0],
      end: x.toRange[1],
    });
  };

  // ---- per-file facts ----
  for (const e of entries) {
    for (const m of e.meta) if (m.kind === 'Component') top(e.file, m.className);

    for (const x of e.edges) {
      const file = x.toFile ?? e.file;
      switch (x.kind) {
        case 'call': {
          const dot = x.to.indexOf('.');
          // `Type.method` resolved by the linker carries the file; unresolved framework calls are dropped.
          // `toName` is the declaring class when the method is inherited.
          const to = x.toFile || dot < 0 ? target(x.toName ?? x.to, file) : target(x.to, e.file);
          // Calling an action creator is already shown as "dispatches"; do not draw it twice.
          if (to && nodes.get(to)?.kind === 'action') break;
          link(source(e, x.from), to, 'calls', x.uncertain ? { uncertain: true } : {});
          break;
        }
        case 'write':
          link(source(e, x.from), member(e.file, x.from.split('.')[0]!, x.to), 'writes');
          break;
        case 'http': {
          const id = add({ id: `endpoint:${x.to}`, kind: 'endpoint', label: x.to, sub: x.uncertain ? 'base URL not known statically' : undefined });
          link(source(e, x.from), id, 'requests', x.uncertain ? { uncertain: true } : {});
          break;
        }
        case 'ngrx-emit':
          link(source(e, x.from), ngrx(x, file), 'dispatches');
          break;
        case 'ngrx-effect':
          link(ngrx(x, file), source(e, x.from), 'triggers');
          break;
        case 'ngrx-on':
          link(ngrx(x, file), source(e, x.from), 'reduces');
          break;
        case 'ngrx-select':
          link(ngrx(x, file), source(e, x.from), 'selects');
          break;
        case 'inject': {
          if (!x.toFile && !tops.has(`${e.file}#${x.to}`)) break;
          link(top(e.file, x.from), top(file, x.to), 'injects');
          break;
        }
        default:
          break;
      }
    }

    // signal graph: what a computed / effect is derived from
    for (const s of e.symbols) {
      if (!s.owner || !s.deps?.length) continue;
      for (const dep of s.deps) link(member(e.file, s.owner, dep), member(e.file, s.owner, s.name), 'feeds');
    }
  }

  // ---- templates: user events, child outputs, child components ----
  /** Everything in a child that makes it fire `output`: emit() calls, template events, model writes. */
  const emitters = (childFile: string, child: string, output: string): string[] => {
    const entry = entries.find((x) => x.file === childFile);
    if (!entry) return [];
    const found = new Set<string>();
    const decl = members.get(`${childFile}#${child}.${output}`)?.sym;
    const isModel = decl?.detail?.startsWith('model') ?? false;
    for (const x of entry.edges) {
      if (!x.from.startsWith(`${child}.`) || x.to !== output) continue;
      if ((x.kind === 'emit' && OUTPUT_DETAILS.has(decl?.detail ?? '')) || (x.kind === 'write' && isModel)) {
        const id = source(entry, x.from);
        if (id) found.add(id);
      }
    }
    return [...found];
  };

  for (const e of entries) {
    for (const t of e.templates) {
      const owner = top(e.file, t.owner);
      const outputsAt = new Map<string, { child: string; childFile: string; output: string }>();
      for (const x of t.edges) {
        if (x.kind === 'uses-component' && x.toName && x.toFile) link(owner, top(x.toFile, x.toName), 'renders');
        if (x.kind === 'child-bind' && x.from.startsWith('(') && x.toName && x.toFile) {
          const [child, output] = x.toName.split('.') as [string, string];
          outputsAt.set(`${x.line}|${x.from}`, { child, childFile: x.toFile, output });
        }
      }

      for (const x of t.edges) {
        if (x.kind !== 'event') continue;
        const [cls, name] = (x.toName ?? x.to).split('.') as [string, string];
        // A call on an injected store or service targets another class, possibly a signalStore
        // whose methods are not parsed: that one gets a node pointing at the store.
        const handler =
          cls === t.owner || !x.toFile
            ? member(e.file, cls, name)
            : member(x.toFile, cls, name) ??
              add({ id: `${x.toFile}#${cls}.${name}`, kind: 'method', label: `${cls}.${name}`, file: x.toFile, line: x.toRange?.[0], end: x.toRange?.[1] });
        if (!handler) continue;

        const wired = outputsAt.get(`${x.line}|${x.from}`);
        const sources = wired ? emitters(wired.childFile, wired.child, wired.output) : [];
        for (const s of sources) link(s, handler, 'emits', { label: x.from });

        // A DOM event (or an output nothing statically emits) gets its own starting node.
        if (!sources.length) {
          const id = add({
            id: `event:${t.file}:${x.line}:${x.from}:${name}`,
            kind: 'event',
            label: `${x.from} ${name}`,
            sub: t.owner,
            file: t.file,
            line: x.line,
          });
          const outputMember = members.get(`${e.file}#${cls}.${name}`)?.sym;
          link(id, handler, outputMember && OUTPUT_DETAILS.has(outputMember.detail ?? '') ? 'emits' : 'handles');
        }
      }
    }
  }

  // A template can fire an output directly, `(click)="done.emit()"`: connect that event to the parent handler.
  for (const e of entries) {
    for (const t of e.templates) {
      for (const x of t.edges) {
        if (x.kind !== 'child-bind' || !x.from.startsWith('(') || !x.toName || !x.toFile) continue;
        const [child, output] = x.toName.split('.') as [string, string];
        const handlerEdge = t.edges.find((y) => y.kind === 'event' && y.line === x.line && y.from === x.from);
        if (!handlerEdge) continue;
        const [cls, name] = handlerEdge.to.split('.') as [string, string];
        const outputNode = `${x.toFile}#${child}.${output}`;
        for (const l of [...links.values()]) {
          if (l.to === outputNode && l.from.startsWith('event:')) link(l.from, member(e.file, cls, name), 'emits', { label: x.from });
        }
      }
    }
  }

  // ---- routes ----
  /** Route nodes by declaring `file:line`; a lazy table mounted twice yields two per line. */
  const routeNodes = new Map<string, { id: string; path: string }[]>();
  const nesting: { id: string; path: string; parent: string }[] = [];
  for (const e of entries) {
    for (const r of e.routes) {
      const id = add({
        id: `route:${e.file}:${r.line}:${r.path}`,
        kind: 'route',
        label: r.path,
        sub: r.redirectTo !== undefined ? `redirect → ${r.redirectTo}` : [r.kind.startsWith('lazy') ? 'lazy' : '', r.data ?? ''].filter(Boolean).join(' ') || undefined,
        file: e.file,
        line: r.line,
      });

      const at = `${e.file}:${r.line}`;
      routeNodes.set(at, [...(routeNodes.get(at) ?? []), { id, path: r.path }]);
      if (r.parent) nesting.push({ id, path: r.path, parent: `${r.parent.file}:${r.parent.line}` });

      if (r.target) {
        const edge = e.edges.find((x) => x.kind === 'route' && x.line === r.line && x.to === r.target);
        const to = edge?.toFile && edge.toRange ? top(edge.toFile, r.target) : topNamed(r.target);
        link(id, to, 'renders');
      }
      for (const guard of r.guards) link(id, topNamed(guard), 'guards');
      for (const resolver of r.resolvers) link(id, topNamed(resolver.split('=')[1] ?? resolver), 'guards', { label: 'resolve' });
    }
  }

  for (const child of nesting) {
    const parents = routeNodes.get(child.parent) ?? [];
    const parent = parents.find((p) => child.path === p.path || child.path.startsWith(`${p.path.replace(/\/$/, '')}/`)) ?? parents[0];
    link(parent?.id, child.id, 'nests');
  }

  const unlink = (from: string | undefined, to: string | undefined, kind: LinkKind) => void links.delete(`${kind}|${from}|${to}`);
  const annotate = (id: string, notes: GraphNote[]) => {
    const node = nodes.get(id);
    if (node) node.notes = [...(node.notes ?? []), ...notes];
  };
  addForms(entries, { add, link, unlink, member, annotate });
  addState(entries, { add, link, unlink, member, annotate });

  return { nodes: [...nodes.values()], links: [...links.values()] };
}

/**
 * Node ids reachable from `start` following flow links forwards ("down") or backwards ("up").
 * A `stop` link reaches its target without continuing beyond it.
 */
export function reach(graph: Graph, start: string, direction: 'down' | 'up'): Set<string> {
  const next = new Map<string, { id: string; stop?: boolean }[]>();
  for (const l of graph.links) {
    if (!FLOW_KINDS.includes(l.kind)) continue;
    const [a, b] = direction === 'down' ? [l.from, l.to] : [l.to, l.from];
    next.set(a, [...(next.get(a) ?? []), { id: b, stop: l.stop }]);
  }
  const seen = new Set<string>([start]);
  /** Reached only through `stop` links: not expanded unless another path arrives. */
  const ends = new Set<string>();
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    for (const { id, stop } of next.get(queue[i]!) ?? []) {
      // Backwards, a silent change explains only the control being traced, not its listeners.
      if (stop && direction === 'up' && queue[i] !== start) continue;
      if (stop && direction === 'down') {
        if (!seen.has(id)) ends.add(id);
        seen.add(id);
      } else if (!seen.has(id) || ends.delete(id)) {
        seen.add(id);
        queue.push(id);
      }
    }
  }
  return seen;
}
