import { pickFile } from './core/imports.js';
import type { CodeSymbol, Edge, FileEntry } from './core/types.js';
import { renderUrl } from './core/url.js';
import { composeRoutes } from './routes-compose.js';

interface Loc {
  file: string;
  start: number;
  end: number;
  /** Class (or store) that declares the member, when the target is one. */
  owner?: string;
}

interface ClassRef {
  file: string;
  name: string;
}

const stripName = (s: string) => s.replace(/<.*$/, '').replace(/\(.*$/, '').trim();
const key = (file: string, name: string) => `${file}#${name}`;

function pushTo<T>(map: Map<string, T[]>, k: string, value: T): void {
  const list = map.get(k);
  if (list) list.push(value);
  else map.set(k, [value]);
}

/**
 * Cross-file linking pass: resolves edges to `file:start-end` where the target is in the project.
 * Declarations are identified by file and name, because names repeat across a project: which one a
 * file means is decided by its imports. Targets that cannot be settled are left without a location
 * (calls are marked uncertain); framework symbols are left untouched.
 */
export function linkEntries(entries: FileEntry[]): void {
  const byFile = new Map(entries.map((e) => [e.file, e]));
  const tops = new Map<string, CodeSymbol[]>(); // file#name
  const declaredIn = new Map<string, string[]>(); // name -> files
  const members = new Map<string, CodeSymbol>(); // file#Owner.name
  const extendsOf = new Map<string, string>(); // file#Class -> base class name
  const elementSelectors = new Map<string, ClassRef[]>();
  const attrSelectors = new Map<string, ClassRef[]>();
  const pipeNames = new Map<string, ClassRef[]>();

  for (const e of entries) {
    for (const s of e.symbols) {
      if (s.owner) {
        const k = key(e.file, `${s.owner}.${s.name}`);
        // A getter and setter share a name: the first one wins.
        if (!members.has(k)) members.set(k, s);
      } else {
        pushTo(tops, key(e.file, s.name), s);
        pushTo(declaredIn, s.name, e.file);
      }
    }
    for (const x of e.edges) if (x.kind === 'extends') extendsOf.set(key(e.file, x.from), stripName(x.to));
    for (const m of e.meta) {
      const ref = { file: e.file, name: m.className };
      if (m.kind === 'Pipe' && m.selector) pushTo(pipeNames, m.selector, ref);
      if ((m.kind === 'Component' || m.kind === 'Directive') && m.selector) {
        for (const part of m.selector.split(',').map((x) => x.trim())) {
          const attr = /\[([\w-]+)\]/.exec(part)?.[1];
          if (attr) pushTo(attrSelectors, attr, ref);
          else if (/^[\w-]+$/.test(part)) pushTo(elementSelectors, part, ref);
        }
      }
    }
  }

  /** The declaration `name` refers to when written in `from`. */
  const resolveTop = (rawName: string, from: FileEntry, hint?: string): { file: string; symbol: CodeSymbol } | undefined => {
    const name = stripName(rawName);
    const file = pickFile(declaredIn.get(name), name, from, hint);
    const list = file ? tops.get(key(file, name)) : undefined;
    // `const X` and `type X` can share a name in one file: the value is what code refers to.
    const symbol = list?.find((s) => s.kind !== 'type' && s.kind !== 'interface') ?? list?.[0];
    return file && symbol ? { file, symbol } : undefined;
  };
  const topLoc = (name: string, from: FileEntry, hint?: string): Loc | undefined => {
    const hit = resolveTop(name, from, hint);
    return hit && { file: hit.file, start: hit.symbol.start, end: hit.symbol.end };
  };
  const classLoc = (ref: ClassRef): Loc | undefined => {
    const s = tops.get(key(ref.file, ref.name))?.find((x) => x.kind === 'class');
    return s && { file: ref.file, start: s.start, end: s.end };
  };

  const baseOf = (ref: ClassRef): ClassRef | undefined => {
    const name = extendsOf.get(key(ref.file, ref.name));
    const entry = byFile.get(ref.file);
    const hit = name && entry ? resolveTop(name, entry) : undefined;
    return hit?.symbol.kind === 'class' ? { file: hit.file, name: hit.symbol.name } : undefined;
  };
  /** The class and its ancestors, nearest first. */
  const lineage = (ref: ClassRef): ClassRef[] => {
    const chain: ClassRef[] = [];
    for (let c: ClassRef | undefined = ref; c && !chain.some((x) => x.file === c!.file && x.name === c!.name); c = baseOf(c)) chain.push(c);
    return chain;
  };
  const memberOf = (ref: ClassRef, member: string): Loc | undefined => {
    for (const c of lineage(ref)) {
      const s = members.get(key(c.file, `${c.name}.${member}`));
      if (s) return { file: c.file, start: s.start, end: s.end, owner: c.name };
    }
    return undefined;
  };
  const resolveMember = (type: string, member: string, from: FileEntry): Loc | undefined => {
    const hit = resolveTop(type, from);
    return hit && memberOf({ file: hit.file, name: hit.symbol.name }, member);
  };
  const isAmbiguous = (type: string, from: FileEntry) =>
    new Set(declaredIn.get(stripName(type))).size > 1 && !resolveTop(type, from) && from.imports[stripName(type)] !== '';

  /** Which component, directive or pipe a template means: the only one, or the one the file imports. */
  const pickDeclared = (list: ClassRef[] | undefined, from: FileEntry): ClassRef | undefined => {
    if (!list?.length) return undefined;
    if (list.length === 1) return list[0];
    const known = list.filter(
      (c) => c.file === from.file || (from.imports[c.name] && pickFile(list.map((x) => x.file), c.name, from) === c.file),
    );
    return known.length === 1 ? known[0] : undefined;
  };

  /** `Group.event` -> the event's line in createActionGroup; undefined when there is no such event. */
  const resolveEvent = (ref: string, from: FileEntry, hint?: string): Loc | undefined => {
    const [group, event, ...rest] = stripName(ref).split('.');
    if (!group || !event || rest.length) return undefined;
    const hit = resolveTop(group, from, hint);
    const line = hit?.symbol.events?.find((x) => x.name === event)?.line;
    return hit && line ? { file: hit.file, start: line, end: line } : undefined;
  };

  /** Anything an NgRx edge can name: a declaration, a group's event, or a feature's selector. */
  const resolveNgrx = (ref: string, from: FileEntry, hint?: string): Loc | undefined => {
    const [head, member] = ref.split('.');
    if (!member) return topLoc(ref, from, hint);
    if (member.startsWith('select') && resolveTop(head!, from, hint)?.symbol.detail?.startsWith('feature')) return topLoc(head!, from, hint);
    return resolveEvent(ref, from, hint);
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
          const loc = member ? resolveMember(cls!, member, e) : topLoc(edge.to, e, edge.toFile);
          if (loc) {
            point(edge, loc, loc.owner && loc.owner !== cls ? `${loc.owner}.${member}` : undefined);
            edge.uncertain = false;
          } else if (isAmbiguous(cls!, e)) edge.uncertain = true;
          break;
        }
        case 'ngrx-emit': {
          // Candidates from effect bodies are kept only if they really name an action.
          if (edge.uncertain) {
            const isAction = edge.to.includes('.')
              ? !!resolveEvent(edge.to, e, edge.toFile)
              : resolveTop(edge.to, e, edge.toFile)?.symbol.detail === 'action';
            if (!isAction) continue;
            edge.uncertain = false;
          }
          const loc = resolveNgrx(edge.to, e, edge.toFile);
          if (loc) point(edge, loc);
          else delete edge.toFile;
          break;
        }
        case 'ngrx-on':
        case 'ngrx-effect':
        case 'ngrx-select':
          point(edge, resolveNgrx(edge.to, e, edge.toFile));
          break;
        case 'inject':
        case 'extends':
        case 'import':
        case 'provide':
        case 'bootstrap':
        case 'route':
          point(edge, topLoc(edge.to, e, edge.toFile));
          break;
        default:
          break;
      }
      keep.push(edge);
    }
    e.edges = keep;

    for (const t of e.templates) {
      for (const edge of t.edges) {
        if (edge.kind === 'event' && edge.via && edge.detail) {
          // Name the method called on the injected type. A signalStore method that cannot be read
          // from syntax points at the store declaration.
          const type = resolveTop(edge.via, e);
          const loc = resolveMember(edge.via, edge.detail, e) ?? (type?.symbol.detail?.startsWith('signalStore') ? topLoc(edge.via, e) : undefined);
          if (loc) {
            edge.to = `${edge.via}.${edge.detail}`;
            point(edge, loc, loc.owner && loc.owner !== edge.via ? `${loc.owner}.${edge.detail}` : undefined);
          } else {
            delete edge.via;
            delete edge.detail;
          }
        } else if (edge.kind === 'uses-component') {
          const cls = pickDeclared(elementSelectors.get(edge.to), e);
          if (cls) point(edge, classLoc(cls), cls.name);
        } else if (edge.kind === 'child-bind' && edge.via) {
          const cls = pickDeclared(elementSelectors.get(edge.via), e);
          if (!cls) continue;
          let member = edge.to;
          let loc = memberOf(cls, member);
          // `(xChange)` has no member of its own: it is the output half of a `model()` / two-way `x`.
          if (!loc && edge.from.startsWith('(') && member.endsWith('Change')) {
            member = member.slice(0, -'Change'.length);
            loc = memberOf(cls, member);
          }
          if (loc) point(edge, loc, `${loc.owner}.${member}`);
        }
      }
      // Framework / third-party components and DOM attributes are noise: keep only project targets.
      t.edges = t.edges.filter((x) => !['uses-component', 'child-bind'].includes(x.kind) || x.toName);
      for (const [pipe, lines] of Object.entries(t.pipes)) {
        const cls = pickDeclared(pipeNames.get(pipe), e);
        if (!cls) continue;
        const edge: Edge = { kind: 'uses-pipe', from: `| ${pipe}`, to: cls.name, line: lines[0] ?? 0 };
        point(edge, classLoc(cls));
        t.edges.push(edge);
      }
      for (const [attr, line] of Object.entries(t.attrs)) {
        const cls = pickDeclared(attrSelectors.get(attr), e);
        if (!cls) continue;
        const edge: Edge = { kind: 'uses-directive', from: `[${attr}]`, to: cls.name, line };
        point(edge, classLoc(cls));
        t.edges.push(edge);
      }
    }
  }

  composeRoutes(entries);
  addInheritedEndpoints(entries, lineage);
}

/**
 * A base class often builds its URLs from members its subclasses define (`readonly resource = 'x'`).
 * Each such subclass gets the endpoints it inherits, with those members filled in.
 */
function addInheritedEndpoints(entries: FileEntry[], lineage: (ref: ClassRef) => ClassRef[]): void {
  const byFile = new Map(entries.map((e) => [e.file, e]));
  const literalsOf = (c: ClassRef) => byFile.get(c.file)!.symbols.find((s) => s.kind === 'class' && s.name === c.name)?.literals ?? {};
  const declares = (c: ClassRef, method: string) => byFile.get(c.file)!.symbols.some((s) => s.owner === c.name && s.name === method);

  const added: { entry: FileEntry; edge: Edge }[] = [];
  for (const entry of entries) {
    for (const symbol of entry.symbols.filter((s) => s.kind === 'class')) {
      const chain = lineage({ file: entry.file, name: symbol.name });
      for (let i = 1; i < chain.length; i++) {
        const ancestor = chain[i]!;
        const calls = byFile.get(ancestor.file)!.edges.filter((x) => x.kind === 'http' && x.urlParts && x.from.startsWith(`${ancestor.name}.`));
        for (const call of calls) {
          const method = call.from.slice(ancestor.name.length + 1);
          // overridden by this class or one in between
          if (chain.slice(0, i).some((c) => declares(c, method))) continue;
          // literals from the declaring class downwards; nearer classes win
          const literals: Record<string, string> = Object.assign({}, ...chain.slice(0, i + 1).reverse().map(literalsOf));
          const own: Record<string, string> = literalsOf(ancestor);
          const fills = call.urlParts!.some((p) => p.t === 'ref' && Object.hasOwn(literals, p.v) && literals[p.v] !== own[p.v]);
          if (!fills) continue;
          const url = renderUrl(call.urlParts!, literals);
          added.push({
            entry,
            edge: {
              kind: 'http',
              from: symbol.name,
              detail: method,
              to: `${call.to.split(' ')[0]} ${url.url}`,
              line: symbol.start,
              uncertain: url.uncertain,
            },
          });
        }
      }
    }
  }
  for (const { entry, edge } of added) entry.edges.push(edge);
}
