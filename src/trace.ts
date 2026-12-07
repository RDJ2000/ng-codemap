/**
 * Joins the per-file form facts of a class and its base classes, then answers: what changes a control,
 * what makes that code run, and what runs because it changed. Pure functions, no Node dependencies.
 */
import type { ClassForms, ControlDecl, FormContext, FormListener, FormOp, FormPass, FormRef } from './core/form-types.js';
import type { FileEntry } from './core/types.js';

export interface Located {
  file: string;
  /** Class that declares the code. */
  owner: string;
}
export type ModelOp = FormOp & Located & { origin?: Origin; causes?: Cause[] };
/** `key` is unique within the model (the per-class `id` is not, once base classes are merged). */
export type ModelListener = FormListener & Located & { key: number; label: string; origin?: Origin; causes?: Cause[] };

/** Where imported code really is, when it is not in the model's own class (a service, helper or child). */
export interface Origin {
  file: string;
  owner: string;
  member: string;
  /** "ProfileRules.prefill" or "MedicineRowComponent.remove". */
  label: string;
  /** The call or binding in the model's class that hands the form over. */
  at: { file: string; line: number; kind: 'call' | 'binding' };
  /** Inside a callback there, e.g. "http.get() emits". */
  via?: string;
}

/** What causes analysis needs from a class: its members, the calls between them, template events, listeners. */
export interface FlowModel {
  members: Map<string, Member>;
  calls: { to: string; context: FormContext }[];
  events: { member: string; name: string; file: string; line: number }[];
  listeners: { key: number; label: string }[];
  /** Members called from other classes: what makes those callers run. */
  external?: Map<string, Cause[]>;
}

export interface ControlInfo {
  root: string;
  path: string[];
  kind?: ControlDecl['kind'];
  file?: string;
  line?: number;
  validators?: string;
}

export interface Member {
  file: string;
  owner: string;
  start: number;
  end: number;
  kind: string;
  detail?: string;
}

export interface FormModel {
  file: string;
  owner: string;
  roots: {
    name: string;
    file: string;
    line: number;
    dynamic?: boolean;
    input?: boolean;
    /** For inputs: where parent templates bind a form to it. */
    from?: { owner: string; control: string; file: string; line: number }[];
  }[];
  /** Declared controls plus those only named by operations or listeners. */
  controls: ControlInfo[];
  ops: ModelOp[];
  listeners: ModelListener[];
  calls: (ClassForms['calls'][number] & Located)[];
  unresolved: (ClassForms['unresolved'][number] & Located)[];
  members: Map<string, Member>;
  /** `(click)` etc. handled by a member, from the templates. */
  events: { member: string; name: string; file: string; line: number }[];
  /**
   * `formControlName` / `[formControl]` in the templates: where the user types into a control.
   * `ref` is set when the template shows which form it belongs to; otherwise only the name is known.
   */
  inputs: { control: string; ref?: FormRef; file: string; line: number }[];
}

const LIFECYCLE = new Set([
  'constructor', 'ngOnChanges', 'ngOnInit', 'ngDoCheck', 'ngAfterContentInit', 'ngAfterContentChecked',
  'ngAfterViewInit', 'ngAfterViewChecked', 'ngOnDestroy', 'writeValue', 'setDisabledState', 'registerOnChange',
]);

/** Operations after which `valueChanges` / `statusChanges` emit (unless `emitEvent: false`). */
export const EMITTING = new Set([
  'setValue', 'patchValue', 'reset', 'enable', 'disable', 'updateValueAndValidity', 'addControl',
  'removeControl', 'setControl', 'push', 'insert', 'removeAt', 'clear',
]);
/** Operations on a group that also reach the controls inside it. */
const DOWNWARD = new Set(['setValue', 'patchValue', 'reset', 'enable', 'disable', 'markAllAsTouched', 'assign']);

export const controlName = (ref: FormRef) => [ref.root, ...ref.path].join('.');

const same = (a: string, b: string) => a === b || a === '?' || b === '?' || a === '*' || b === '*';
/** True when `a` is `b` or an ancestor of `b`. */
const covers = (a: FormRef, b: FormRef) =>
  a.root === b.root && a.path.length <= b.path.length && a.path.every((s, i) => same(s, b.path[i]!));
const equals = (a: FormRef, b: FormRef) => a.path.length === b.path.length && covers(a, b);

/** Whether the operation changes the control: directly, or through a group around it. */
export function affects(op: FormOp, control: FormRef): 'direct' | 'group' | undefined {
  if (equals(op.ref, control)) return 'direct';
  if (!DOWNWARD.has(op.op) || !covers(op.ref, control)) return undefined;
  if (op.keys && !op.keys.includes(control.path[op.ref.path.length]!)) return undefined;
  return 'group';
}

/** Whether the operation makes the listener run. */
export function fires(op: FormOp, listener: FormListener): boolean {
  if (op.silent) return false;
  if (!EMITTING.has(op.op) && !(op.op === 'setErrors' && listener.stream !== 'valueChanges')) return false;
  // A change emits on the control and on every group above it.
  if (covers(listener.ref, op.ref)) return true;
  return affects(op, listener.ref) === 'group';
}

const stripType = (s: string) => s.replace(/<.*$/, '');

/** One model per class that owns or inherits a form. */
export function buildForms(entries: FileEntry[]): FormModel[] {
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
  const formsOf = (file: string, owner: string) => byFile.get(file)?.forms?.find((f) => f.owner === owner);

  /** `file#Class` of every class something else extends. */
  const extended = new Set(
    entries.flatMap((e) => e.edges.filter((x) => x.kind === 'extends' && x.toFile).map((x) => `${x.toFile}#${stripType(x.to)}`)),
  );
  const models: FormModel[] = [];
  /** Per model: the hand-overs to resolve, with contexts already in the model's terms. */
  const pending = new Map<FormModel, { pass: FormPass; context: FormContext; ref: FormRef; at: Located }[]>();
  const chains = new Map<FormModel, { entry: FileEntry; owner: string }[]>();

  for (const entry of entries) {
    for (const symbol of entry.symbols.filter((s) => s.kind === 'class')) {
      // A plain base class runs only as part of its subclasses, which report its code.
      if (extended.has(`${entry.file}#${symbol.name}`) && !entry.meta.some((m) => m.className === symbol.name)) continue;
      const chain = lineage(entry.file, symbol.name);
      if (!chain.some((c) => c.entry.forms?.some((f) => f.owner === c.owner))) continue;
      const model: FormModel = {
        file: entry.file, owner: symbol.name, roots: [], controls: [], ops: [], listeners: [], calls: [], unresolved: [],
        members: new Map(), events: [], inputs: [],
      };
      const aliases: Record<string, FormRef> = {};
      const raw: { forms: ClassForms; at: Located }[] = [];
      // Base classes last, so the nearest declaration of a name wins.
      for (const c of chain) {
        for (const s of c.entry.symbols) {
          if (s.owner === c.owner && !model.members.has(s.name)) {
            model.members.set(s.name, { file: c.entry.file, owner: c.owner, start: s.start, end: s.end, kind: s.kind, detail: s.detail });
          }
        }
        const forms = formsOf(c.entry.file, c.owner);
        if (!forms) continue;
        const at = { file: c.entry.file, owner: c.owner };
        raw.push({ forms, at });
        for (const [name, ref] of Object.entries(forms.aliases)) aliases[name] ??= ref;
        for (const root of forms.roots) {
          const known = model.roots.find((r) => r.name === root.name);
          // A subclass may only mention the type; the declaration with controls is the useful one.
          if (known && model.controls.some((x) => x.root === root.name)) continue;
          if (!known) {
            model.roots.push({
              name: root.name, file: at.file, line: root.line,
              ...(root.dynamic ? { dynamic: true } : {}), ...(root.input ? { input: true } : {}),
            });
          }
          for (const control of root.controls) {
            model.controls.push({
              root: root.name, path: control.path, kind: control.kind, file: at.file, line: control.line,
              ...(control.validators ? { validators: control.validators } : {}),
            });
          }
        }
      }
      if (!model.roots.length) continue;

      const rootNames = new Set(model.roots.map((r) => r.name));
      const expand = (ref: FormRef): FormRef | undefined => {
        let current = ref;
        for (let i = 0; i < 5 && aliases[current.root]; i++) {
          const target = aliases[current.root]!;
          current = { root: target.root, path: [...target.path, ...current.path] };
        }
        return rootNames.has(current.root) ? current : undefined;
      };

      const handovers: { pass: FormPass; context: FormContext; ref: FormRef; at: Located }[] = [];
      for (const { forms, at } of raw) {
        const keys = new Map<number, number>();
        for (const l of forms.listeners) {
          const ref = expand(l.ref);
          if (!ref) continue;
          keys.set(l.id, model.listeners.length);
          model.listeners.push({ ...l, ref, ...at, key: model.listeners.length, label: `${controlName(ref)}.${l.stream}` });
        }
        const context = (c: FormContext): FormContext =>
          c.via?.kind === 'listener'
            ? { member: c.member, via: { kind: 'listener', ids: c.via.ids.flatMap((id) => (keys.has(id) ? [keys.get(id)!] : [])) } }
            : c;
        for (const l of model.listeners) if (l.file === at.file && l.owner === at.owner) l.context = context(l.context);
        for (const op of forms.ops) {
          const ref = expand(op.ref);
          if (ref) model.ops.push({ ...op, ref, context: context(op.context), ...at });
        }
        for (const c of forms.calls) model.calls.push({ ...c, context: context(c.context), ...at });
        for (const u of forms.unresolved) model.unresolved.push({ ...u, ...at });
        for (const pass of forms.passes ?? []) {
          const ref = expand(pass.ref);
          if (ref) handovers.push({ pass, context: context(pass.context), ref, at });
        }
      }
      pending.set(model, handovers);
      chains.set(model, chain);

      for (const c of chain) {
        for (const t of c.entry.templates.filter((x) => x.owner === c.owner)) {
          // A subclass with its own template replaces the base's.
          if (c.owner !== symbol.name && entry.templates.some((x) => x.owner === symbol.name)) continue;
          for (const x of t.edges) {
            if (x.kind === 'event' && !x.via) model.events.push({ member: x.to.split('.')[1]!, name: x.from, file: t.file, line: x.line });
          }
          for (const x of t.otherEvents ?? []) {
            if (model.members.has(x.member)) model.events.push({ member: x.member, name: x.name, file: t.file, line: x.line });
          }
          for (const x of t.formStatements ?? []) {
            const ref = expand({ root: x.path[0]!, path: x.path.slice(1) });
            if (!ref) continue;
            model.ops.push({
              ref, op: x.op, line: x.line, file: t.file, owner: c.owner,
              context: { member: 'template', via: { kind: 'template', label: x.event, line: x.line } },
              ...(x.silent ? { silent: true } : {}),
            });
          }
          const placed = new Set<string>();
          for (const binding of t.formBindings ?? []) {
            const ref = expand({ root: binding.path[0]!, path: binding.path.slice(1) });
            if (!ref) continue;
            const control = binding.path.at(-1)!;
            placed.add(`${control}@${binding.line}`);
            model.inputs.push({ control, ref, file: t.file, line: binding.line });
          }
          for (const [control, lines] of Object.entries(t.controls)) {
            for (const line of lines) if (!placed.has(`${control}@${line}`)) model.inputs.push({ control, file: t.file, line });
          }
        }
      }
      (model as FormModel & { expand?: typeof expand }).expand = expand;
      models.push(model);
    }
  }

  // ---- forms handed to services, helper functions and other methods of the class ----
  /** `file#owner#arg:member:index` of every parameter some caller hands a form to. */
  const reached = new Set<string>();

  /** The code a hand-over goes to: a method of this class (or a base), a service method, or a helper. */
  const calleeOf = (pass: FormPass, at: Located, members?: Map<string, Member>): { file: string; forms: ClassForms; member: string } | undefined => {
    if (pass.local) {
      const declaring = members?.get(pass.to);
      const file = declaring?.file ?? at.file;
      const owner = declaring?.owner ?? at.owner;
      const forms = formsOf(file, owner);
      return forms && { file, forms, member: pass.to };
    }
    const method = pass.to.includes('.') ? pass.to.split('.').pop()! : undefined;
    const edge = byFile.get(at.file)?.edges.find(
      (x) => x.kind === 'call' && x.line === pass.line && x.toFile && (x.to === pass.to || (method && x.to.endsWith(`.${method}`))),
    );
    if (!method) {
      // A helper function: imported (the call edge names its file) or declared in the same file.
      const file = edge?.toFile ?? at.file;
      const forms = byFile.get(file)?.forms?.find((f) => f.fn && f.owner === pass.to);
      return forms && { file, forms, member: pass.to };
    }
    if (!edge?.toFile) return undefined;
    const owner = (edge.toName ?? edge.to).split('.')[0]!;
    // An inherited service method: its declaring class.
    for (const c of lineage(edge.toFile, owner)) {
      const forms = formsOf(c.entry.file, c.owner);
      if (forms?.params.some((p) => p.member === method) || forms?.passes.some((p) => p.context.member === method)) {
        return { file: c.entry.file, forms, member: method };
      }
    }
    return undefined;
  };

  const importCall = (
    model: FormModel,
    callee: { file: string; forms: ClassForms; member: string },
    index: number,
    ref: FormRef,
    site: { context: FormContext; file: string; line: number; maybe?: boolean },
    depth: number,
  ) => {
    const { file, forms, member } = callee;
    const argRoot = `arg:${member}:${index}`;
    const marker = `${file}#${forms.owner}#${argRoot}`;
    reached.add(marker);
    if (depth > 4) return;
    const remap = (r: FormRef): FormRef => ({ root: ref.root, path: [...ref.path, ...r.path] });
    const origin = (m: string): Origin => ({
      file, owner: forms.owner, member: m, label: forms.fn ? forms.owner : `${forms.owner}.${m}`,
      at: { file: site.file, line: site.line, kind: 'call' },
    });
    const keys = new Map<number, number>();
    for (const l of forms.listeners.filter((x) => x.ref.root === argRoot)) {
      const key = model.listeners.length;
      keys.set(l.id, key);
      const r = remap(l.ref);
      model.listeners.push({ ...l, ref: r, file, owner: forms.owner, key, label: `${controlName(r)}.${l.stream}`, context: site.context, origin: origin(l.context.member) });
    }
    for (const op of forms.ops.filter((x) => x.ref.root === argRoot)) {
      const via = op.context.via;
      const ids = via?.kind === 'listener' ? via.ids.flatMap((id) => (keys.has(id) ? [keys.get(id)!] : [])) : [];
      model.ops.push({
        ...op,
        ref: remap(op.ref),
        file,
        owner: forms.owner,
        // Runs when the caller's code runs, or when an imported listener fires.
        context: ids.length ? { member: site.context.member, via: { kind: 'listener', ids } } : site.context,
        origin: { ...origin(op.context.member), ...(via && via.kind !== 'listener' ? { via: via.label } : {}) },
        ...(op.maybe || site.maybe ? { maybe: true } : {}),
      });
    }
    // The callee hands the form on: follow it.
    for (const pass of forms.passes.filter((p) => p.ref.root === argRoot)) {
      const next = calleeOf(pass, { file, owner: forms.owner });
      if (next) importCall(model, next, pass.index, remap(pass.ref), { ...site, maybe: site.maybe || pass.maybe }, depth + 1);
    }
  };

  for (const model of models) {
    for (const { pass, context, ref, at } of pending.get(model) ?? []) {
      const callee = calleeOf(pass, at, model.members);
      if (callee) importCall(model, callee, pass.index, ref, { context, file: at.file, line: pass.line, ...(pass.maybe ? { maybe: true } : {}) }, 0);
    }
  }

  // ---- forms handed to child components through template inputs ----
  const done = new Set<FormModel>();
  const importChildren = (model: FormModel, stack: FormModel[]) => {
    if (done.has(model) || stack.includes(model)) return;
    const expand = (model as FormModel & { expand: (r: FormRef) => FormRef | undefined }).expand;
    for (const c of chains.get(model) ?? []) {
      for (const t of c.entry.templates.filter((x) => x.owner === c.owner)) {
        for (const bound of t.formInputs ?? []) {
          const ref = expand({ root: bound.path[0]!, path: bound.path.slice(1) });
          const edge = t.edges.find((x) => x.kind === 'child-bind' && x.line === bound.line && x.from === `[${bound.input}]` && x.toFile && x.toName);
          if (!ref || !edge) continue;
          const [childOwner, input] = edge.toName!.split('.') as [string, string];
          const child = models.find((m) => m.file === edge.toFile && m.owner === childOwner);
          const childRoot = child?.roots.find((r) => r.name === input);
          if (!child || !childRoot) continue;
          importChildren(child, [...stack, model]);
          (childRoot.from ??= []).push({ owner: model.owner, control: controlName(ref), file: t.file, line: bound.line });
          importChild(model, child, input, ref, { file: t.file, line: bound.line });
        }
      }
    }
    done.add(model);
  };

  /** "(click) template L21" -> "MedicineRowComponent: (click) template L21". */
  const childCauses = (child: FormModel, causes: Cause[]): Cause[] =>
    causes.map((c) => ({
      trigger: `${child.owner}: ${c.trigger}`,
      through: c.through.map((s) => ({ member: `${child.owner}.${s.member}`, line: s.line })),
    }));

  const importChild = (model: FormModel, child: FormModel, input: string, ref: FormRef, at: { file: string; line: number }) => {
    const remap = (r: FormRef): FormRef => ({ root: ref.root, path: [...ref.path, ...r.path] });
    const keys = new Map<number, number>();
    const origin = (m: string, inner?: Origin): Origin =>
      inner ?? { file: child.file, owner: child.owner, member: m, label: `${child.owner}.${m}`, at: { ...at, kind: 'binding' } };
    for (const l of child.listeners.filter((x) => x.ref.root === input)) {
      const key = model.listeners.length;
      keys.set(l.key, key);
      const r = remap(l.ref);
      model.listeners.push({
        ...l, ref: r, key, label: `${controlName(r)}.${l.stream}`,
        context: { member: `${child.owner}.${l.context.member}` },
        origin: origin(l.context.member, l.origin),
        causes: childCauses(child, l.causes ?? causesOf(child, l.context.member)),
      });
    }
    for (const op of child.ops.filter((x) => x.ref.root === input)) {
      const via = op.context.via;
      const ids = via?.kind === 'listener' ? via.ids.flatMap((id) => (keys.has(id) ? [keys.get(id)!] : [])) : [];
      model.ops.push({
        ...op,
        ref: remap(op.ref),
        context: ids.length
          ? { member: `${child.owner}.${op.context.member}`, via: { kind: 'listener', ids } }
          : { member: `${child.owner}.${op.context.member}`, ...(via && via.kind !== 'listener' ? { via } : {}) },
        origin: op.origin ?? (via?.kind === 'template'
          ? { ...origin(op.context.member), label: `${child.owner} template ${via.label}` }
          : origin(op.context.member)),
        // In a callback, show what set the subscription up; the listener itself is named on the line above.
        causes: childCauses(child, op.causes ?? (via?.kind === 'listener' ? causesOf(child, op.context.member) : causesFor(child, op.context))),
      });
    }
    for (const i of child.inputs.filter((x) => x.ref?.root === input)) model.inputs.push({ ...i, ref: remap(i.ref!) });
  };

  for (const model of models) importChildren(model, []);

  // ---- what is left: parameters nobody hands a form to, and controls only named by operations ----
  for (const model of models) {
    for (const c of chains.get(model) ?? []) {
      const forms = formsOf(c.entry.file, c.owner);
      for (const p of forms?.params ?? []) {
        if (!p.report || reached.has(`${c.entry.file}#${c.owner}#${p.root}`)) continue;
        for (const op of forms!.ops.filter((o) => o.ref.root === p.root)) {
          model.unresolved.push({
            op: op.op, line: op.line, member: op.context.member, file: c.entry.file, owner: c.owner,
            receiver: [p.name, ...op.ref.path].join('.'),
          });
        }
      }
    }
    model.unresolved.sort((a, b) => a.line - b.line);
    model.ops.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file === model.file ? -1 : b.file === model.file ? 1 : a.file.localeCompare(b.file)));
    const known = new Set(model.controls.map((c) => controlName(c)));
    // Controls built elsewhere (a factory function, a child's template) are known from how they are used.
    const usedRefs = [...model.ops.map((o) => o.ref), ...model.listeners.map((l) => l.ref), ...model.inputs.flatMap((i) => (i.ref ? [i.ref] : []))];
    for (const ref of [...model.roots.map((r) => ({ root: r.name, path: [] })), ...usedRefs]) {
      if (ref.path.includes('?') || known.has(controlName(ref))) continue;
      known.add(controlName(ref));
      model.controls.push({ root: ref.root, path: ref.path });
    }
    delete (model as FormModel & { expand?: unknown }).expand;
  }
  return models;
}

// ---------- why code runs ----------

export interface Cause {
  /** "ngOnInit", "(click) template L3", "form.qty.valueChanges", ... or "no caller found". */
  trigger: string;
  /** Members between the trigger and the code, nearest first. */
  through: { member: string; line?: number }[];
}

const listenerName = (l: { label: string }) => l.label;

function viaCause(model: FlowModel, context: FormContext): string[] {
  const via = context.via;
  if (!via) return [];
  if (via.kind === 'template') return [`${via.label} template L${via.line}`];
  if (via.kind !== 'listener') return [via.label];
  return via.ids.flatMap((id) => model.listeners.filter((l) => l.key === id).map(listenerName));
}

const MAX_CAUSES = 8;

/** A large component asks about the same members many times. */
const causeCache = new WeakMap<FlowModel, Map<string, Cause[]>>();

export function causesOf(model: FlowModel, member: string): Cause[] {
  const cache = causeCache.get(model) ?? new Map<string, Cause[]>();
  causeCache.set(model, cache);
  let causes = cache.get(member);
  if (!causes) cache.set(member, (causes = findCauses(model, member)));
  return causes;
}

/** Everything that leads to `member` running, found by walking callers (shortest path per trigger). */
function findCauses(model: FlowModel, member: string): Cause[] {
  const causes = new Map<string, Cause>();
  const add = (trigger: string, through: Cause['through']) => {
    const key = trigger === 'no caller found' ? `${trigger} ${through.at(-1)?.member}` : trigger;
    if (!causes.has(key)) causes.set(key, { trigger, through });
  };
  const step = (name: string) => ({ member: name, line: model.members.get(name)?.start });

  const seen = new Set([member]);
  const queue: { name: string; through: Cause['through'] }[] = [{ name: member, through: [] }];
  for (let i = 0; i < queue.length; i++) {
    const { name, through } = queue[i]!;
    const path = name === member ? through : [...through, step(name)];
    let found = false;
    const trigger = (t: string) => {
      found = true;
      add(t, path);
    };
    if (LIFECYCLE.has(name)) trigger(name);
    for (const e of model.events.filter((x) => x.member === name)) trigger(`${e.name} template L${e.line}`);
    const detail = model.members.get(name)?.detail ?? '';
    if (detail.startsWith('@HostListener')) trigger(detail);
    if (detail.includes('@Input')) trigger(`@Input ${name} set`);
    if (detail === 'effect') trigger('effect()');
    for (const c of model.external?.get(name) ?? []) {
      found = true;
      add(c.trigger, [...path, ...c.through]);
    }
    for (const call of model.calls.filter((c) => c.to === name)) {
      found = true;
      const from = call.context.member;
      const reasons = viaCause(model, call.context);
      if (reasons.length) {
        // The member holding the callback only set it up: the stream is the cause, not that member.
        for (const reason of reasons) add(reason, path);
      } else if (!seen.has(from)) {
        seen.add(from);
        queue.push({ name: from, through: path });
      }
    }
    if (!found) {
      // A field initializer runs when the class is created.
      add(model.members.get(name)?.kind === 'property' ? 'class field initializer' : 'no caller found', path);
    }
  }
  return [...causes.values()];
}

/** Causes of one change or subscription: its callback's trigger, or whatever calls its member. */
export function causesFor(model: FlowModel, context: FormContext): Cause[] {
  if (context.via?.kind === 'template') return [{ trigger: `${context.via.label} template L${context.via.line}`, through: [] }];
  const direct = viaCause(model, context);
  if (direct.length) return direct.map((trigger) => ({ trigger, through: [] }));
  return causesOf(model, context.member);
}

// ---------- cascades ----------

/** Changes that happen when a listener runs: inside its callbacks, or in methods they call. */
function opsRunBy(model: FormModel, key: number): ModelOp[] {
  const inListener = (c: FormContext) => c.via?.kind === 'listener' && c.via.ids.includes(key);
  const members = new Set(model.calls.filter((c) => inListener(c.context)).map((c) => c.to));
  for (const m of members) for (const c of model.calls) if (c.context.member === m && !c.context.via) members.add(c.to);
  return model.ops.filter((o) => inListener(o.context) || (!o.context.via && members.has(o.context.member)));
}

/** Listener chains that lead back to themselves, as readable paths. */
export function findLoops(model: FormModel): string[] {
  const next = new Map(
    model.listeners.map((l) => [
      l.key,
      opsRunBy(model, l.key).flatMap((op) => model.listeners.filter((other) => fires(op, other)).map((other) => ({ to: other.key, op }))),
    ]),
  );
  const loops = new Map<string, string>();
  const state = new Map<number, 'open' | 'done'>();
  const stack: { key: number; step?: string }[] = [];
  const visit = (key: number) => {
    state.set(key, 'open');
    const frame: { key: number; step?: string } = { key };
    stack.push(frame);
    for (const { to, op } of next.get(key) ?? []) {
      frame.step = `${op.op} ${controlName(op.ref)} L${op.line}`;
      if (state.get(to) === 'open') {
        const cycle = stack.slice(stack.findIndex((f) => f.key === to));
        const id = cycle.map((f) => f.key).sort((a, b) => a - b).join(',');
        const text = cycle.map((f) => `${listenerName(model.listeners[f.key]!)} → ${f.step}`).join(' → ');
        if (!loops.has(id)) loops.set(id, `${text} → ${listenerName(model.listeners[to]!)}`);
      } else if (!state.has(to)) visit(to);
    }
    stack.pop();
    state.set(key, 'done');
  };
  for (const l of model.listeners) if (!state.has(l.key)) visit(l.key);
  return [...loops.values()];
}

// ---------- queries ----------

export interface ControlTrace {
  component: string;
  file: string;
  control: string;
  declared?: { file: string; line: number; kind?: string; validators?: string };
  userInput: { file: string; line: number; uncertain?: boolean }[];
  changes: { op: ModelOp; causes: Cause[] }[];
  /** Operations on a group around this control. */
  groupChanges: { op: ModelOp; causes: Cause[] }[];
  listeners: { listener: ModelListener; causes: Cause[] }[];
  /** Listeners that run when this control changes. */
  fired: string[];
}

/** Template bindings that write to a control. */
export function userInputs(model: FormModel, control: ControlInfo): ControlTrace['userInput'] {
  const last = control.path.at(-1) ?? control.root;
  const matching = model.controls.filter((c) => c.path.at(-1) === last && c.kind !== 'group' && c.kind !== 'array');
  if (control.kind === 'group' || control.kind === 'array') return [];
  return model.inputs
    .filter((i) => (i.ref ? equals(i.ref, control) : i.control === last))
    .map((i) => {
      const unsure = i.ref ? i.ref.path.includes('?') : matching.length > 1;
      return { file: i.file, line: i.line, ...(unsure ? { uncertain: true } : {}) };
    });
}

export function traceControl(model: FormModel, control: ControlInfo): ControlTrace {
  const ref = { root: control.root, path: control.path };
  const withCauses = (ops: ModelOp[]) => ops.map((op) => ({ op, causes: op.causes ?? causesFor(model, op.context) }));
  const direct = model.ops.filter((o) => affects(o, ref) === 'direct');
  const listeners = model.listeners.filter((l) => equals(l.ref, ref));
  const inputs = userInputs(model, control);
  const fired = new Set<string>();
  for (const l of model.listeners) {
    if ((inputs.length && covers(l.ref, ref)) || direct.some((o) => fires(o, l))) fired.add(`${listenerName(l)} L${l.line}`);
  }
  return {
    component: model.owner,
    file: model.file,
    control: controlName(ref),
    ...(control.line ? { declared: { file: control.file!, line: control.line, kind: control.kind, validators: control.validators } } : {}),
    userInput: inputs,
    changes: withCauses(direct),
    groupChanges: withCauses(model.ops.filter((o) => affects(o, ref) === 'group')),
    listeners: listeners.map((listener) => ({ listener, causes: listener.causes ?? causesFor(model, listener.context) })),
    fired: [...fired],
  };
}

/**
 * Controls matching `Component.form.a.b`, `form.a.b` or a trailing part such as `a.b` or `b`.
 * An exact match from the form name wins over a trailing match.
 */
export function findControls(models: FormModel[], query: string): { model: FormModel; control: ControlInfo }[] {
  const parts = query.split('.');
  const owned = models.filter((m) => m.owner === parts[0]);
  const scope = owned.length ? owned : models;
  const wanted = (owned.length ? parts.slice(1) : parts).join('.');
  const all = scope.flatMap((model) => model.controls.map((control) => ({ model, control })));
  if (!wanted) return all.filter((x) => !x.control.path.length);
  const exact = all.filter((x) => controlName(x.control) === wanted);
  return exact.length ? exact : all.filter((x) => controlName(x.control).endsWith(`.${wanted}`));
}

// ---------- text ----------

const range = (line?: number) => (line ? ` L${line}` : '');
export const MARKER = '      ';

/** `member` is already named on the line above: "in ngOnInit <- ngOnInit" says nothing twice. */
export function causeLines(all: Cause[], member: string): string[] {
  const causes = all.filter((c) => c.through.length || c.trigger !== member);
  const out = causes.slice(0, MAX_CAUSES).map((c) => {
    const through = c.through.map((s) => `${s.member}${range(s.line)}`);
    if (through.length && through.at(-1)!.startsWith(`${c.trigger} `)) return `${MARKER}<- ${through.join(' <- ')}`;
    return `${MARKER}<- ${[...through, c.trigger].join(' <- ')}`;
  });
  if (causes.length > MAX_CAUSES) out.push(`${MARKER}… +${causes.length - MAX_CAUSES} more triggers`);
  return out;
}

function opLines(model: FormModel, { op, causes }: { op: ModelOp; causes: Cause[] }, showTarget: boolean): string[] {
  const member = model.members.get(op.context.member);
  const flags = [
    !showTarget && op.ref.path.includes('?') ? ' ? (control named at run time)' : '',
    op.maybe ? ' ? (one of several controls)' : '',
    op.silent ? ' (emitEvent: false)' : '',
    op.condition ? ` ${op.condition}` : '',
    op.after ? `  after: ${op.after.join('; ')}` : '',
  ].join('');
  const elsewhere = op.file !== model.file ? ` @${op.file}` : '';
  const via = op.context.via;
  const head = `  L${op.line} ${op.op}${showTarget ? ` ${controlName(op.ref)}` : ''}${flags}${elsewhere}`;
  if (op.origin) {
    const o = op.origin;
    const handed = o.at.kind === 'call'
      ? `called in ${model.owner}.${op.context.member} L${o.at.line}`
      : `bound in ${o.at.file} L${o.at.line}`;
    const inside = o.via ? `callback when ${o.via} in ` : via?.kind === 'listener' ? `${viaCause(model, op.context).join(' / ')} callback in ` : '';
    const chain = op.causes ?? (via?.kind === 'listener' ? causesOf(model, op.context.member) : causes);
    return [head, `${MARKER}in ${inside}${o.label} (${handed})`, ...causeLines(chain, o.at.kind === 'call' ? op.context.member : '')];
  }
  if (via?.kind === 'template') {
    return [`  L${op.line} ${op.op}${showTarget ? ` ${controlName(op.ref)}` : ''}${flags}${elsewhere}`, `${MARKER}in template ${via.label}`];
  }
  const where = via
    ? via.kind === 'listener'
      ? `in ${viaCause(model, op.context).join(' / ')} callback, set up in ${op.context.member}${range(member?.start)}`
      : `in ${via.kind === 'async' ? `callback when ${via.label}` : via.label} (L${via.line}), set up in ${op.context.member}${range(member?.start)}`
    : `in ${op.context.member}${range(member?.start)}`;
  // For callbacks the trigger is already named; show what set the subscription up instead.
  const chain = via ? causesOf(model, op.context.member) : causes;
  return [
    `  L${op.line} ${op.op}${showTarget ? ` ${controlName(op.ref)}` : ''}${flags}${elsewhere}`,
    `${MARKER}${where}`,
    ...causeLines(chain, op.context.member),
  ];
}

export function renderTrace(model: FormModel, trace: ControlTrace): string {
  const d = trace.declared;
  const out = [
    `${trace.control}  (${trace.component}, ${trace.file})${d ? `  declared ${d.file !== trace.file ? `@${d.file} ` : ''}L${d.line}` : ''}${d?.validators ? `  validators: ${d.validators}` : ''}`,
  ];
  if (trace.userInput.length) {
    out.push('User input', ...trace.userInput.map((i) => `  template ${i.file} L${i.line}${i.uncertain ? ' ?' : ''}`));
  }
  out.push('Changed by');
  out.push(...(trace.changes.length ? trace.changes.flatMap((c) => opLines(model, c, false)) : ['  no direct change found']));
  if (trace.groupChanges.length) {
    out.push('Also changed through a group around it', ...trace.groupChanges.flatMap((c) => opLines(model, c, true)));
  }
  out.push('Listened to by');
  if (!trace.listeners.length) out.push('  nothing');
  for (const { listener: l, causes } of trace.listeners) {
    const ops = l.operators.length ? ` |> ${l.operators.join(',')}` : '';
    out.push(`  L${l.line}${l.end !== l.line ? `-${l.end}` : ''} ${l.stream}${ops}${l.file !== model.file ? ` @${l.file}` : ''}`);
    if (l.origin) {
      const o = l.origin;
      out.push(`${MARKER}set up in ${o.label} (${o.at.kind === 'call' ? `called in ${model.owner}.${l.context.member} L${o.at.line}` : `bound in ${o.at.file} L${o.at.line}`})`);
      out.push(...causeLines(l.causes ?? causesOf(model, l.context.member), o.at.kind === 'call' ? l.context.member : ''));
      continue;
    }
    out.push(`${MARKER}set up in ${l.context.member}${range(model.members.get(l.context.member)?.start)}`, ...causeLines(causesOf(model, l.context.member), l.context.member));
  }
  if (trace.fired.length) out.push('A change here runs', ...trace.fired.map((f) => `  ${f}`));
  return `${out.join('\n')}\n`;
}

export interface FormsDoc {
  main: string;
  /** Only for large forms: name is a suffix like "p1" -> files/<path>.forms.p1.md */
  parts: { name: string; text: string }[];
}

/** Above this many lines of control blocks, the document becomes an index plus part files of this size. */
const PART_LINES = 400;

/** One document per file: every form of its classes, control by control. */
export function renderFormsDoc(models: FormModel[], partLines = PART_LINES): FormsDoc {
  const out = [
    `# Forms in ${models[0]!.file}`,
    '',
    'For each control: what changes it (with line), what makes that code run (`<-`, nearest first), and what listens.',
    'A change to a group (`reset`, `patchValue`, `disable`, ...) also reaches the controls inside it; it is listed under the group.',
    'Static analysis: `?` marks a match that syntax cannot settle.',
  ];
  /** Control blocks, placed once their total size is known; `at` is where each belongs. */
  const blocks: { title: string; lines: string[]; at: number }[] = [];
  for (const model of models) {
    for (const root of model.roots) {
      const controls = model.controls.filter((c) => c.root === root.name);
      out.push('', `## ${model.owner}.${root.name}  L${root.line}${root.file !== model.file ? ` @${root.file}` : ''}${root.dynamic ? '  (some controls are built dynamically ?)' : ''}${root.input ? '  (input)' : ''}`);
      if (root.from?.length) out.push(`bound from: ${root.from.map((f) => `${f.owner}.${f.control} (${f.file} L${f.line})`).join(', ')}`);
      else if (root.input) out.push('bound from: no parent template found');
      out.push(`controls: ${controls.filter((c) => c.path.length).map((c) => `${c.path.join('.')}${range(c.line)}`).join(', ') || 'none declared here'}`);
      out.push(...formSummary(model, root.name));
      for (const control of controls) {
        const trace = traceControl(model, control);
        const dynamic = !control.path.length ? model.ops.filter((o) => o.ref.root === root.name && o.ref.path.includes('?')) : [];
        if (!trace.changes.length && !trace.listeners.length && !dynamic.length) continue;
        // Group changes are listed once, under the group they are made on.
        const lines = ['', ...`### ${renderTrace(model, { ...trace, groupChanges: [] }).trimEnd()}`.split('\n')];
        if (dynamic.length) {
          lines.push('Changes to a control named at run time ?');
          lines.push(...dynamic.flatMap((op) => opLines(model, { op, causes: op.causes ?? causesFor(model, op.context) }, true)));
        }
        blocks.push({ title: `${model.owner}.${trace.control}`, lines, at: out.length });
      }
    }
    const loops = findLoops(model);
    if (loops.length) out.push('', `## Possible loops in ${model.owner}`, ...loops.map((l) => `- ${l}`));
    if (model.unresolved.length) {
      out.push('', `## Not resolved in ${model.owner} (the control is only known at run time)`);
      out.push(...model.unresolved.map((u) => `- L${u.line} ${u.receiver}.${u.op} in ${u.member}${u.file !== model.file ? ` @${u.file}` : ''}`));
    }
  }
  return layoutDoc(out, blocks, partLines, models[0]!.file, 'forms');
}

/**
 * Puts control or field blocks back into the document, or, when they are too long to read at once,
 * turns the document into an index and writes the blocks to part files.
 */
export function layoutDoc(
  out: string[],
  blocks: { title: string; lines: string[]; at: number }[],
  partLines: number,
  file: string,
  kind: 'forms' | 'state' | 'triggers',
): FormsDoc {
  const parts: FormsDoc['parts'] = [];
  if (blocks.reduce((sum, b) => sum + b.lines.length, 0) <= partLines) {
    // Small enough to read whole: put each block back where it belongs, last first.
    for (const block of [...blocks].reverse()) out.splice(block.at, 0, ...block.lines);
  } else {
    let lines: string[] = [];
    let titles: string[] = [];
    const index = ['', `## Where each ${kind === 'forms' ? 'control' : kind === 'state' ? 'field' : 'trigger'} is`, ''];
    const flush = () => {
      if (!lines.length) return;
      const name = `p${parts.length + 1}`;
      parts.push({ name, text: `# ${kind === 'forms' ? 'Forms' : kind === 'state' ? 'State' : 'Triggers'} in ${file}, ${name}\n${lines.join('\n')}\n` });
      index.push(`- ${name}: ${titles.join(', ')}`);
      lines = [];
      titles = [];
    };
    for (const block of blocks) {
      if (lines.length + block.lines.length > partLines) flush();
      lines.push(...block.lines);
      titles.push(block.title);
    }
    flush();
    const base = file.split('/').pop();
    const what = {
      forms: 'Large form: this is an index. Read only the part that names your control',
      state: 'Much state: this is an index. Read only the part that names your field',
      triggers: 'Many triggers: this is an index. Read only the part that names your event or hook',
    }[kind];
    out.splice(2, 0, `${what} (${base}.${kind}.<part>.md, next to this file).`, '');
    out.push(...index);
  }
  return { main: `${out.join('\n')}\n`, parts };
}

/** File -> the models worth writing a document for. */
export function formsByFile(entries: FileEntry[]): Map<string, FormModel[]> {
  const out = new Map<string, FormModel[]>();
  for (const model of buildForms(entries)) out.set(model.file, [...(out.get(model.file) ?? []), model]);
  return out;
}

// ---------- summary table ----------

/** One row per control that something touches: where it changes, how many triggers, input, listeners. */
export function formSummary(model: FormModel, root: string): string[] {
  const rows: { text: string; key: number }[] = [];
  for (const control of model.controls.filter((c) => c.root === root)) {
    const ref = { root: control.root, path: control.path };
    const direct = model.ops.filter((o) => affects(o, ref) === 'direct');
    const triggers = new Set(direct.flatMap((o) => (o.causes ?? causesFor(model, o.context)).map((c) => c.trigger)));
    const input = userInputs(model, control).length > 0;
    const listeners = traceControl(model, control).listeners.length;
    if (!direct.length && !input && !listeners) continue;
    rows.push({ text: `| ${controlName(ref)} | ${direct.length} | ${triggers.size} | ${input ? 'yes' : ''} | ${listeners || ''} |`, key: triggers.size * 1000 + direct.length });
  }
  return summaryTable('| control | changed in | triggers | user input | listeners |', rows);
}

const SUMMARY_ROWS = 40;

/** A markdown table of the busiest rows (most triggers first) in declaration order, capped for huge classes. */
export function summaryTable(header: string, rows: { text: string; key: number }[]): string[] {
  if (!rows.length) return [];
  const kept = rows.length > SUMMARY_ROWS ? new Set([...rows].sort((a, b) => b.key - a.key).slice(0, SUMMARY_ROWS)) : new Set(rows);
  const more = rows.length - kept.size;
  return [
    '',
    header,
    header.replace(/[^|]+/g, '---'),
    ...rows.filter((r) => kept.has(r)).map((r) => r.text),
    ...(more ? [`(${more} quieter rows not shown; the blocks below list them)`] : []),
  ];
}
