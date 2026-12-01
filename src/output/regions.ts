import type { CodeSymbol, FileEntry } from '../core/types.js';

export interface Region {
  id: number;
  name: string;
  members: CodeSymbol[];
}

const STOP = new Set([
  'get', 'set', 'the', 'and', 'for', 'with', 'from', 'handle', 'init', 'load', 'update', 'destroy', 'change', 'click', 'new', 'all',
]);

const tokens = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2 && !STOP.has(t));

function nameFor(members: CodeSymbol[]): string | undefined {
  const count = new Map<string, number>();
  for (const m of members) for (const t of new Set(tokens(m.name))) count.set(t, (count.get(t) ?? 0) + 1);
  const best = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
  return best && best[1] >= 2 ? `${best[0]}*` : undefined;
}

const span = (members: CodeSymbol[]) => [Math.min(...members.map((m) => m.start)), Math.max(...members.map((m) => m.end))] as const;

function finish(groups: { name?: string; members: CodeSymbol[] }[]): Region[] {
  return groups
    .filter((g) => g.members.length)
    .map((g, i) => {
      const members = [...g.members].sort((a, b) => a.start - b.start);
      const [s, e] = span(members);
      return { id: i + 1, name: g.name ?? nameFor(members) ?? `L${s}-${e}`, members };
    })
    .sort((a, b) => span(a.members)[0] - span(b.members)[0])
    .map((r, i) => ({ ...r, id: i + 1 }));
}

/** Author-marked regions inside the class, if at least two of them contain members. */
function byComments(cls: CodeSymbol, members: CodeSymbol[], e: FileEntry): Region[] | undefined {
  const marked = e.regions.filter((r) => r.start >= cls.start && r.end <= cls.end);
  if (marked.length < 2) return undefined;
  const groups = marked.map((r) => ({ name: r.name, members: members.filter((m) => m.start >= r.start && m.start <= r.end) }));
  const taken = new Set(groups.flatMap((g) => g.members));
  const rest = members.filter((m) => !taken.has(m));
  if (rest.length) groups.push({ name: 'other', members: rest });
  return groups.filter((g) => g.members.length).length >= 2 ? finish(groups) : undefined;
}

/** Connected components of members that share state or call each other. */
function byCoupling(cls: CodeSymbol, members: CodeSymbol[], e: FileEntry): Region[] | undefined {
  const parent = new Map<string, string>(members.map((m) => [m.name, m.name]));
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const union = (a: string, b: string) => parent.set(find(a), find(b));
  const owners = new Map<string, string>();
  const prefix = `${cls.name}.`;
  for (const edge of e.edges) {
    if (!edge.from.startsWith(prefix) || !['read', 'write', 'call'].includes(edge.kind)) continue;
    const m = edge.from.slice(prefix.length);
    if (!parent.has(m)) continue;
    if (edge.kind === 'call' && edge.to.startsWith(prefix)) {
      const target = edge.to.slice(prefix.length);
      if (parent.has(target)) union(m, target);
    } else if (edge.kind !== 'call') {
      const first = owners.get(edge.to);
      if (first) union(m, first);
      else owners.set(edge.to, m);
    }
  }
  const comps = new Map<string, CodeSymbol[]>();
  for (const m of members) {
    const k = find(m.name);
    comps.set(k, [...(comps.get(k) ?? []), m]);
  }
  const groups: { name?: string; members: CodeSymbol[] }[] = [];
  const misc: CodeSymbol[] = [];
  for (const list of comps.values()) (list.length === 1 ? misc.push(...list) : groups.push({ members: list }));
  if (groups.length < 2) return undefined;
  if (Math.max(...groups.map((g) => g.members.length)) > members.length * 0.7) return undefined;
  if (misc.length) groups.push({ name: 'misc', members: misc });
  return finish(groups);
}

/** Fallback: consecutive chunks in line order. */
function byChunks(members: CodeSymbol[], size: number): Region[] {
  const groups: { members: CodeSymbol[] }[] = [];
  for (let i = 0; i < members.length; i += size) groups.push({ members: members.slice(i, i + size) });
  return finish(groups);
}

/** Splits a big class into regions: author regions, then state/call coupling, then line-order chunks. */
export function splitRegions(cls: CodeSymbol, members: CodeSymbol[], e: FileEntry, chunk = 12): Region[] {
  return byComments(cls, members, e) ?? byCoupling(cls, members, e) ?? byChunks(members, chunk);
}
