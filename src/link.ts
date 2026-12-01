import type { Edge, FileEntry } from './core/types.js';

interface Loc {
  file: string;
  start: number;
  end: number;
}

const stripName = (s: string) => s.replace(/<.*$/, '').replace(/\(.*$/, '').trim();

/**
 * Cross-file linking pass. Builds indexes of every top-level symbol, class member,
 * selector and pipe, then resolves edges to `file:start-end` where the target is in the project.
 * Unresolvable targets (framework or node_modules symbols) are left untouched.
 */
export function linkEntries(entries: FileEntry[]): void {
  const top = new Map<string, Loc[]>();
  const members = new Map<string, Loc>();
  const bases = new Map<string, string>();
  const elementSelectors = new Map<string, string>();
  const attrSelectors = new Map<string, string>();
  const pipeNames = new Map<string, string>();
  const actionNames = new Set<string>();

  for (const e of entries) {
    for (const s of e.symbols) {
      if (s.owner) members.set(`${s.owner}.${s.name}`, { file: e.file, start: s.start, end: s.end });
      else {
        const list = top.get(s.name) ?? [];
        list.push({ file: e.file, start: s.start, end: s.end });
        top.set(s.name, list);
        if (s.detail === 'action' || s.detail === 'actionGroup') actionNames.add(s.name);
      }
    }
    for (const x of e.edges) if (x.kind === 'extends') bases.set(x.from, stripName(x.to));
    for (const m of e.meta) {
      if (m.kind === 'Pipe' && m.selector) pipeNames.set(m.selector, m.className);
      if ((m.kind === 'Component' || m.kind === 'Directive') && m.selector) {
        for (const part of m.selector.split(',').map((x) => x.trim())) {
          const attr = /\[([\w-]+)\]/.exec(part)?.[1];
          if (attr) attrSelectors.set(attr, m.className);
          else if (/^[\w-]+$/.test(part)) elementSelectors.set(part, m.className);
        }
      }
    }
  }

  const resolveTop = (name: string, hint?: string): Loc | undefined => {
    const list = top.get(stripName(name));
    if (!list?.length) return undefined;
    if (hint) {
      const match = list.find((l) => l.file === hint || l.file.replace(/\.ts$/, '') === hint);
      if (match) return match;
    }
    return list.length === 1 ? list[0] : undefined;
  };

  const resolveMember = (cls: string, member: string): Loc | undefined => {
    const seen = new Set<string>();
    for (let c: string | undefined = cls; c && !seen.has(c); c = bases.get(c)) {
      seen.add(c);
      const hit = members.get(`${c}.${member}`);
      if (hit) return hit;
    }
    return undefined;
  };

  const point = (edge: Edge, loc: Loc | undefined, name?: string) => {
    if (!loc) return;
    edge.toFile = loc.file;
    edge.toRange = [loc.start, loc.end];
    if (name) edge.toName = name;
  };

  for (const e of entries) {
    const keep: Edge[] = [];
    for (const edge of e.edges) {
      switch (edge.kind) {
        case 'call': {
          const [cls, ...rest] = edge.to.split('.');
          const member = rest.join('.');
          // `Type.method` resolves through the class (and its bases); a bare name is an imported helper.
          const loc = member ? (cls ? resolveMember(cls, member) : undefined) : resolveTop(edge.to, edge.toFile);
          if (loc) {
            point(edge, loc);
            edge.uncertain = false;
          }
          break;
        }
        case 'ngrx-emit':
          if (edge.uncertain) {
            const hit = resolveTop(edge.to);
            if (!hit || !actionNames.has(stripName(edge.to))) continue;
          }
          point(edge, resolveTop(edge.to));
          break;
        case 'inject':
        case 'extends':
        case 'import':
        case 'provide':
        case 'bootstrap':
        case 'route':
        case 'ngrx-on':
        case 'ngrx-effect':
        case 'ngrx-select':
          point(edge, resolveTop(edge.to, edge.toFile));
          break;
        default:
          break;
      }
      keep.push(edge);
    }
    e.edges = keep;

    for (const t of e.templates) {
      for (const edge of t.edges) {
        if (edge.kind === 'uses-component') {
          const cls = elementSelectors.get(edge.to);
          if (cls) point(edge, resolveTop(cls), cls);
        } else if (edge.kind === 'child-bind' && edge.via) {
          const cls = elementSelectors.get(edge.via);
          const loc = cls ? resolveMember(cls, edge.to) : undefined;
          if (cls && loc) point(edge, loc, `${cls}.${edge.to}`);
        }
      }
      // Framework / third-party components and DOM attributes are noise: keep only project targets.
      t.edges = t.edges.filter((x) => !['uses-component', 'child-bind'].includes(x.kind) || x.toName);
      for (const [pipe, lines] of Object.entries(t.pipes)) {
        const cls = pipeNames.get(pipe);
        if (cls) {
          const edge: Edge = { kind: 'uses-pipe', from: `| ${pipe}`, to: cls, line: lines[0] ?? 0 };
          point(edge, resolveTop(cls));
          t.edges.push(edge);
        }
      }
      for (const [attr, line] of Object.entries(t.attrs)) {
        const cls = attrSelectors.get(attr);
        if (cls) {
          const edge: Edge = { kind: 'uses-directive', from: `[${attr}]`, to: cls, line };
          point(edge, resolveTop(cls));
          t.edges.push(edge);
        }
      }
    }
  }
}
