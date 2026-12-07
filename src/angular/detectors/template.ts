import { readFileSync } from 'node:fs';
import type { Detector, Edge, TemplateBlock, TemplateEntry } from '../../core/types.js';
import { hashText, rel } from '../../core/util.js';
import { NAMED_CHILD_OPS, OPS } from './form-trace.js';

/** Child nodes can live under several keys depending on the node type. */
const CHILD_KEYS = ['branches', 'cases', 'children', 'empty', 'placeholder', 'loading', 'error'];

/** Keys that hold source spans, never AST children. */
const SPAN_KEYS = new Set(['span', 'sourceSpan', 'nameSpan', 'keySpan', 'valueSpan', 'startSourceSpan', 'endSourceSpan']);

/** Angular's compiler classes keep their names in the published fesm build. */
const kindOf = (n: any): string => (n?.constructor?.name ?? '').replace(/\$\d+$/, '');

const src = (x: any): string => x?.source ?? x?.ast?.source ?? '?';

function deferLabel(n: any): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(n.triggers ?? {})) {
    if (!v) continue;
    parts.push(k === 'when' ? `when ${src((v as any).value)}` : `on ${k}`);
  }
  for (const [k, v] of Object.entries(n.prefetchTriggers ?? {})) {
    if (v) parts.push(k === 'when' ? `prefetch when ${src((v as any).value)}` : `prefetch on ${k}`);
  }
  return parts.length ? `@defer (${parts.join('; ')})` : '@defer';
}

function blockLabel(n: any, kind: string, isFirstBranch: boolean): string | undefined {
  switch (kind) {
    case 'IfBlock':
      return `@if (${src(n.branches?.[0]?.expression)})`;
    case 'IfBlockBranch':
      if (isFirstBranch) return undefined; // already labelled by its IfBlock
      return n.expression ? `@else if (${src(n.expression)})` : '@else';
    case 'ForLoopBlock':
      return `@for (${n.item?.name ?? '?'} of ${src(n.expression)})`;
    case 'ForLoopBlockEmpty':
      return '@empty';
    case 'SwitchBlock':
      return `@switch (${src(n.expression)})`;
    case 'SwitchBlockCase':
      return n.expression ? `@case (${src(n.expression)})` : '@default';
    case 'DeferredBlock':
      return deferLabel(n);
    case 'DeferredBlockPlaceholder':
      return '@placeholder';
    case 'DeferredBlockLoading':
      return '@loading';
    case 'DeferredBlockError':
      return '@error';
    case 'LetDeclaration':
      return `@let ${n.name} = ${src(n.value)}`;
    case 'Content':
      return `<ng-content${n.selector && n.selector !== '*' ? ` select="${n.selector}"` : ''}>`;
    case 'Template': {
      const attrs: any[] = n.templateAttrs ?? [];
      if (!attrs.length) return undefined; // plain <ng-template>
      return '*' + attrs.map((a) => (a.value?.source ? `${a.name}=${a.value.source}` : a.name)).join(' ');
    }
    default:
      return undefined;
  }
}

/** Walk an expression AST, reporting implicit-receiver property reads and pipe names. */
function scanExpr(
  ast: any,
  onRead: (name: string) => void,
  onPipe: (name: string) => void,
  onField: (name: string) => void,
  seen = new WeakSet<object>(),
): void {
  if (!ast || typeof ast !== 'object' || seen.has(ast)) return;
  seen.add(ast);
  if (Array.isArray(ast)) {
    for (const x of ast) scanExpr(x, onRead, onPipe, onField, seen);
    return;
  }
  const kind = kindOf(ast);
  if (kind === 'PropertyRead' && typeof ast.name === 'string') {
    // `foo` (implicit receiver) is a member of this component; `x.foo` may be a model field.
    if (kindOf(ast.receiver).includes('Receiver')) onRead(ast.name);
    else onField(ast.name);
  }
  if (kind === 'LiteralPrimitive' && typeof ast.value === 'string') onField(ast.value);
  if (kind === 'BindingPipe' && typeof ast.name === 'string') onPipe(ast.name);
  for (const [key, value] of Object.entries(ast)) {
    if (SPAN_KEYS.has(key)) continue;
    if (value && typeof value === 'object') scanExpr(value, onRead, onPipe, onField, seen);
  }
}

/** `form.controls.address` or `form.get('a.b')` -> its parts; undefined when it is anything else. */
function formPath(source: string | undefined): string[] | undefined {
  const text = (source ?? '')
    .replace(/\bthis\.|[!?]/g, '')
    .replace(/\.get\(['"]([\w.]+)['"]\)/g, '.$1')
    .replace(/\.controls\b/g, '')
    .replace(/\[['"](\w+)['"]\]/g, '.$1')
    // `group()`: a signal input read
    .replace(/\(\s*\)/g, '')
    .trim();
  return /^[A-Za-z_$][\w$]*(\.\w+)*$/.test(text) ? text.split('.').map((s) => (/^\d+$/.test(s) ? '*' : s)) : undefined;
}

type PathOf = (source: string | undefined) => string[] | undefined;

/** Form operations written straight into an event handler: `form.reset(); form.get('a')?.disable()`. */
function formStatements(handler: string, pathOf: PathOf): { path: string[]; op: string; silent: boolean }[] {
  return handler.split(';').flatMap((statement) => {
    const call = /^\s*([\w$.?!'"\[\]]+(?:\(\))?(?:\.get\(['"][\w.]+['"]\)[?!]*)*(?:\.controls[\w$.?!'"\[\]]*)?)\.(\w+)\s*\((.*)\)\s*$/s.exec(statement);
    if (!call || !OPS.has(call[2]!)) return [];
    const [, receiver, op, args] = call as unknown as [string, string, string, string];
    let path = pathOf(receiver);
    if (path && NAMED_CHILD_OPS.has(op)) path = [...path, /^\s*['"](\w+)['"]/.exec(args)?.[1] ?? '?'];
    return path ? [{ path, op, silent: /\bemitEvent\s*:\s*false\b/.test(args) }] : [];
  });
}

/**
 * Follows `[formGroup]`, `formGroupName` and `formArrayName` down the tree, so each `formControlName`
 * is known by its full path. Returns the path that applies to the element's children.
 */
function formScope(n: any, scope: string[] | undefined, line: number, found: (path: string[], line: number) => void, pathOf: PathOf): string[] | undefined {
  const named = (name: string): string | undefined => {
    const fixed = (n.attributes ?? []).find((a: any) => a.name === name)?.value;
    if (fixed) return fixed;
    const bound = (n.inputs ?? []).find((i: any) => i.name === name);
    if (!bound) return undefined;
    const text = src(bound.value);
    // `[formGroupName]="i"` picks an array element.
    return /^['"]\w+['"]$/.test(text) ? text.slice(1, -1) : name === 'formControlName' ? '?' : '*';
  };
  const expression = (name: string) => (n.inputs ?? []).find((i: any) => i.name === name);
  const group = expression('formGroup');
  if (group) return pathOf(src(group.value));
  const direct = expression('formControl');
  if (direct) {
    const path = pathOf(src(direct.value));
    if (path) found(path, line);
  }
  const control = named('formControlName');
  if (control && scope) found([...scope, ...control.split('.')], line);
  const nested = named('formGroupName') ?? named('formArrayName');
  return nested && scope ? [...scope, nested] : scope;
}

/**
 * Writes to component state in an event handler: `open = !open`, `filter.status = x`, `count.set(1)`,
 * `page++`. Only the first name is kept; whether it is a member is checked by the caller.
 */
function stateStatements(handler: string): { target: string; op: string; value?: string }[] {
  return handler.split(';').flatMap((raw) => {
    const statement = raw.trim();
    const assign = /^([A-Za-z_$][\w$]*)((?:\.[\w$]+)*)\s*([-+*/]?=)(?!=)\s*([\s\S]+)$/.exec(statement);
    if (assign) return [{ target: assign[1]!, op: `${assign[2] ? `${assign[2]} ` : ''}${assign[3]}`.replace(/^\./, '.').trim(), value: assign[4]!.trim().slice(0, 60) }];
    const step = /^([A-Za-z_$][\w$]*)\s*(\+\+|--)$|^(\+\+|--)\s*([A-Za-z_$][\w$]*)$/.exec(statement);
    if (step) return [{ target: (step[1] ?? step[4])!, op: (step[2] ?? step[3])! }];
    const call = /^([A-Za-z_$][\w$]*)\.(set|update|next|mutate)\s*\(([\s\S]*)\)$/.exec(statement);
    if (call) return [{ target: call[1]!, op: call[2]!, value: call[3]!.trim().slice(0, 60) }];
    return [];
  });
}

const rootIdent = (s: string | undefined) => /^\s*([A-Za-z_$][\w$]*)/.exec(s ?? '')?.[1];
const STATIC_SKIP = new Set(['class', 'id', 'style', 'type', 'name', 'ngSkipHydration', 'i18n']);

/**
 * Template analysis using the project's own `@angular/compiler`: control-flow and structural
 * blocks with line ranges, event handlers linked to class members, member reads, pipes,
 * form controls, reference variables and child-component bindings.
 */
export const templateDetector: Detector = {
  name: 'template',
  run({ root, relPath, entry, env, shared }) {
    if (!shared.components.length) return;
    if (!env.compiler) {
      entry.warnings.push('template: project compiler unavailable, templates skipped');
      return;
    }
    for (const comp of shared.components) {
      let text: string;
      let offset = 0;
      let file: string;
      let inline = false;
      if (comp.templatePath) {
        try {
          text = readFileSync(comp.templatePath, 'utf8');
        } catch {
          entry.warnings.push(`template: cannot read ${comp.templatePath}`);
          continue;
        }
        file = rel(root, comp.templatePath);
        entry.inputs[file] = hashText(text);
      } else if (comp.inline) {
        text = comp.inline.text;
        offset = comp.inline.lineOffset;
        file = relPath;
        inline = true;
      } else continue;

      const parsed = env.compiler.parseTemplate(text, file, { preserveWhitespaces: false });
      if (parsed.errors?.length) entry.warnings.push(`template: ${file} has parse errors`);

      const members = new Map(
        entry.symbols.filter((s) => s.owner === comp.className && s.kind !== 'class').map((s) => [s.name, s]),
      );
      const blocks: TemplateBlock[] = [];
      const edges: Edge[] = [];
      const tpl: TemplateEntry = { file, inline, owner: comp.className, blocks, edges, reads: {}, pipes: {}, controls: {}, attrs: {}, refs: [] };
      const seen = new Set<string>();
      const addEdge = (e: Edge) => {
        const key = `${e.kind}|${e.line}|${e.from}|${e.to}|${e.via ? e.detail : ''}`;
        if (!seen.has(key)) {
          seen.add(key);
          edges.push(e);
        }
      };
      const lineOf = (span: any) => span.start.line + 1 + offset;
      const endOf = (span: any) => span.end.line + 1 + offset;
      const addLine = (map: Record<string, number[]>, key: string, line: number) => {
        const list = (map[key] ??= []);
        if (!list.includes(line)) list.push(line);
      };
      const fieldRef = (name: string, line: number) => {
        if (shared.fieldNames.has(name)) entry.fieldRefs.push({ name, file, line });
      };
      const scan = (expr: any, line: number) =>
        scanExpr(
          expr,
          (name) => (members.has(name) ? addLine(tpl.reads, name, line) : addLine((tpl.otherReads ??= {}), name, line)),
          (name) => addLine(tpl.pipes, name, line),
          (name) => fieldRef(name, line),
        );

      /** `@for (row of form.controls.rows.controls)`: loop variable -> the control it stands for. */
      const loopPath = (loops: Map<string, string[]>): PathOf => (source) => {
        const path = formPath(source);
        const alias = path && loops.get(path[0]!);
        return alias ? [...alias, ...path!.slice(1)] : path;
      };
      const visit = (nodes: any[], depth: number, parentKind: string, scope?: string[], loops = new Map<string, string[]>()) => {
        nodes.forEach((n, i) => {
          if (!n || typeof n !== 'object') return;
          const kind = kindOf(n);
          const span = n.sourceSpan;
          const line = span ? lineOf(span) : 0;
          const label = span ? blockLabel(n, kind, i === 0 && parentKind === 'IfBlock') : undefined;
          if (label) blocks.push({ label, start: line, end: endOf(span), depth });

          // Reads in control-flow and declaration expressions.
          if (kind === 'IfBlockBranch' || kind === 'SwitchBlockCase') scan(n.expression, line);
          if (kind === 'IfBlock') scan(n.branches?.[0]?.expression, line);
          if (kind === 'ForLoopBlock' || kind === 'SwitchBlock') scan(n.expression, line);
          if (kind === 'LetDeclaration') scan(n.value, line);
          if (kind === 'BoundText') scan(n.value, line);
          if (kind === 'DeferredBlock') {
            for (const t of Object.values(n.triggers ?? {}) as any[]) if (t?.value) scan(t.value, line);
          }

          // A loop over a form array's controls makes its variable stand for one element.
          let childLoops = loops;
          const over = kind === 'ForLoopBlock' ? { item: n.item?.name, of: src(n.expression) }
            : kind === 'Template' ? {
                item: (n.variables ?? []).find((v: any) => v.value === '$implicit')?.name,
                of: src((n.templateAttrs ?? []).find((a: any) => a.name === 'ngForOf')?.value),
              }
            : undefined;
          if (over?.item && /\.controls\s*$/.test(over.of ?? '')) {
            const path = loopPath(loops)(over.of);
            if (path) childLoops = new Map([...loops, [over.item, [...path, '*']]]);
          }
          const pathOf = loopPath(childLoops);

          // A structural directive repeats the element's attributes on its wrapper: read them once.
          const childScope =
            kind === 'Element' || (kind === 'Template' && !n.templateAttrs?.length)
              ? formScope(n, scope, line, (path, at) => (tpl.formBindings ??= []).push({ path, line: at }), pathOf)
              : scope;

          const tag: string | undefined = kind === 'Element' ? n.name : kind === 'Template' ? n.tagName : undefined;
          const isChildComponent = kind === 'Element' && typeof tag === 'string' && tag.includes('-');
          if (isChildComponent) addEdge({ kind: 'uses-component', from: `<${tag}>`, to: tag!, line });

          for (const ref of n.references ?? []) {
            tpl.refs.push({ name: ref.name, tag: tag ?? kind, line: ref.sourceSpan ? lineOf(ref.sourceSpan) : line });
          }
          for (const a of n.attributes ?? []) {
            if (!(a.name in tpl.attrs)) tpl.attrs[a.name] = line;
            if (['formControlName', 'formGroupName', 'formArrayName'].includes(a.name) && a.value) {
              addLine(tpl.controls, a.value, line);
              fieldRef(a.value, line);
            }
            if (isChildComponent && !STATIC_SKIP.has(a.name)) {
              addEdge({ kind: 'child-bind', from: a.name, to: a.name, via: tag!, line, detail: JSON.stringify(a.value ?? '') });
            }
          }
          for (const a of n.templateAttrs ?? []) {
            if (!(a.name in tpl.attrs)) tpl.attrs[a.name] = line;
            if (a.value?.ast) scan(a.value, line);
          }
          for (const inp of n.inputs ?? []) {
            const at = inp.sourceSpan ? lineOf(inp.sourceSpan) : line;
            if (!(inp.name in tpl.attrs)) tpl.attrs[inp.name] = at;
            scan(inp.value, at);
            if (inp.name === 'formControl' || inp.name === 'formGroup') {
              const id = rootIdent(inp.value?.source);
              if (id && inp.name === 'formControl') addLine(tpl.controls, id, at);
            }
            if (isChildComponent) {
              addEdge({ kind: 'child-bind', from: `[${inp.name}]`, to: inp.name, via: tag!, line: at, detail: src(inp.value) });
              // A form (or part of one) handed to a child component; whether it is a form is decided later.
              const path = pathOf(src(inp.value));
              if (path && members.has(path[0]!)) (tpl.formInputs ??= []).push({ input: inp.name, path, tag: tag!, line: at });
            }
            // `[(ngModel)]="name"`: the user writes `name`.
            const twoWay = (n.outputs ?? []).some((o: any) => o.name === `${inp.name}Change`);
            const bound = rootIdent(src(inp.value));
            if (twoWay && bound && members.has(bound)) {
              (tpl.stateStatements ??= []).push({ target: bound, op: 'two-way binding', event: `[(${inp.name})]`, line: at });
            }
          }
          for (const o of n.outputs ?? []) {
            const at = o.sourceSpan ? lineOf(o.sourceSpan) : line;
            if (!(o.name in tpl.attrs)) tpl.attrs[o.name] = at;
            const target = rootIdent(o.handler?.source);
            const member = target ? members.get(target) : undefined;
            if (member && o.sourceSpan) {
              // `field.method(...)` on an injected store or service: the linker may name the method.
              const call = /^\s*(\w+)\??\.(\w+)\s*\(/.exec(o.handler?.source ?? '');
              const type = call && call[1] === member.name ? shared.fields.get(comp.className)?.get(member.name) : undefined;
              addEdge({
                kind: 'event',
                from: `(${o.name})`,
                to: `${comp.className}.${member.name}`,
                line: at,
                toRange: [member.start, member.end],
                ...(type ? { via: type, detail: call![2]! } : {}),
              });
            }
            // A handler calling something the class does not declare, probably inherited: resolved by the tracers.
            if (!member && target && o.sourceSpan && /^\s*[\w$]+\s*\(/.test(o.handler?.source ?? '')) {
              (tpl.otherEvents ??= []).push({ member: target, name: `(${o.name})`, line: at });
            }
            for (const s of stateStatements(o.handler?.source ?? '')) {
              // Two-way bindings are recorded from their input; `x = $event` would repeat them.
              const twoWay = o.name.endsWith('Change') && (n.inputs ?? []).some((i: any) => `${i.name}Change` === o.name);
              if (members.has(s.target) && !twoWay) (tpl.stateStatements ??= []).push({ ...s, event: `(${o.name})`, line: at });
            }
            for (const { silent, ...statement } of formStatements(o.handler?.source ?? '', pathOf)) {
              // Whether the first name is a form is decided later; other objects are dropped there.
              if (members.has(statement.path[0]!)) {
                (tpl.formStatements ??= []).push({ ...statement, event: `(${o.name})`, line: at, ...(silent ? { silent } : {}) });
              }
            }
            // Handlers are not "reads", but string keys and field accesses inside them are field uses.
            scanExpr(o.handler, () => {}, () => {}, (name) => fieldRef(name, at));
            if (isChildComponent) {
              addEdge({ kind: 'child-bind', from: `(${o.name})`, to: o.name, via: tag!, line: at, detail: src(o.handler) });
            }
          }

          for (const key of CHILD_KEYS) {
            const v = n[key];
            if (Array.isArray(v)) visit(v, label ? depth + 1 : depth, kind, childScope, childLoops);
            else if (v && typeof v === 'object') visit([v], label ? depth + 1 : depth, kind, childScope, childLoops);
          }
        });
      };
      visit(parsed.nodes, 0, '');
      entry.templates.push(tpl);
    }
  },
};
