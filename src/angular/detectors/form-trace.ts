import { Node, SyntaxKind, type ClassDeclaration, type SourceFile } from 'ts-morph';
import { isFn, receiverOf } from '../../core/ast.js';
import type { ClassForms, ControlDecl, FormContext, FormListener, FormOp, FormParam, FormPass, FormRef, FormRootDecl, FormVia } from '../../core/form-types.js';
import type { Detector, TemplateEntry } from '../../core/types.js';

const BUILDERS = new Set(['FormBuilder', 'NonNullableFormBuilder', 'UntypedFormBuilder']);
const CLASS_KINDS: Record<string, ControlDecl['kind']> = {
  FormGroup: 'group',
  FormArray: 'array',
  FormControl: 'control',
  FormRecord: 'record',
  UntypedFormGroup: 'group',
  UntypedFormArray: 'array',
  UntypedFormControl: 'control',
};
const BUILDER_KINDS: Record<string, ControlDecl['kind']> = { group: 'group', array: 'array', control: 'control', record: 'record' };
const FORM_TYPE = /\b(?:Untyped)?Form(?:Group|Array|Control|Record)\b|\bAbstractControl\b/;

/** Method names that change a control. Several are generic, so the receiver must be a form. */
export const OPS = new Set([
  'setValue', 'patchValue', 'reset', 'enable', 'disable',
  'setValidators', 'addValidators', 'removeValidators', 'clearValidators', 'setAsyncValidators', 'clearAsyncValidators',
  'setErrors', 'markAsTouched', 'markAsUntouched', 'markAsDirty', 'markAsPristine', 'markAllAsTouched', 'markAsPending',
  'updateValueAndValidity', 'addControl', 'registerControl', 'removeControl', 'setControl',
  'push', 'insert', 'removeAt', 'clear',
]);
/** Operations only a form control has: seeing one proves what the receiver is. */
const FORM_ONLY = new Set([
  'patchValue', 'setValidators', 'addValidators', 'clearValidators', 'setAsyncValidators', 'markAsTouched',
  'markAllAsTouched', 'markAsDirty', 'markAsPristine', 'updateValueAndValidity',
]);
/** Reported when the receiver cannot be named. Others (`reset`, `push`, ...) are too common on other objects. */
const REPORT_UNRESOLVED = new Set([...FORM_ONLY, 'setValue', 'enable', 'disable', 'setErrors', 'removeValidators', 'removeAt']);
/** The first argument names a child of the receiver. */
export const NAMED_CHILD_OPS = new Set(['addControl', 'registerControl', 'removeControl', 'setControl']);
const STREAMS = new Set(['valueChanges', 'statusChanges', 'events']);
const COMBINERS = new Set(['merge', 'combineLatest', 'concat', 'zip', 'race', 'forkJoin']);
const TIMERS = new Set(['setTimeout', 'setInterval', 'queueMicrotask', 'requestAnimationFrame']);
const ITERATORS = new Set(['forEach', 'map', 'filter', 'some', 'every', 'find']);

export const short = (text: string, max = 60) => {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/** Binary search: `getStartLineNumber` scans from the top, too slow for very large files. */
export const lineAt = (sf: SourceFile, pos: number) => sf.compilerNode.getLineAndCharacterOfPosition(pos).line + 1;

function unwrap(n: Node): Node {
  while (
    Node.isParenthesizedExpression(n) ||
    Node.isNonNullExpression(n) ||
    Node.isAsExpression(n) ||
    Node.isSatisfiesExpression(n) ||
    Node.isTypeAssertion(n)
  ) n = n.getExpression();
  return n;
}

const literal = (n: Node | undefined): string | undefined =>
  n?.asKind(SyntaxKind.StringLiteral)?.getLiteralValue() ?? n?.asKind(SyntaxKind.NoSubstitutionTemplateLiteral)?.getLiteralValue();

const segment = (s: string) => (/^\d+$/.test(s) ? '*' : s);

/** `get('a.b')`, `get(['a', 'b'])`, `get('items.0')`; anything else is `?`. */
function pathOf(arg: Node | undefined): string[] {
  if (!arg) return ['?'];
  const text = literal(arg);
  if (text !== undefined) return text.split('.').map(segment);
  const array = arg.asKind(SyntaxKind.ArrayLiteralExpression);
  if (array) {
    return array.getElements().map((e) => {
      const s = literal(e);
      return s !== undefined ? segment(s) : e.getKind() === SyntaxKind.NumericLiteral ? '*' : '?';
    });
  }
  return ['?'];
}

type Resolved = FormRef | 'unknown-receiver' | undefined;

/** Per class (or function) being analysed: what syntax alone cannot tell `resolveRef`. */
const ctx = {
  /** Signal inputs: `this.group()` reads the form the parent passed. */
  signalInputs: new Set<string>(),
  /** Parameters seen as receivers: root -> declaration. */
  params: new Map<string, { name: string; member: string; line: number; typed: boolean }>(),
};

/** The member or function a parameter list belongs to, when it is one (not an inline callback). */
function declaredName(fn: Node): string | undefined {
  if (Node.isMethodDeclaration(fn) || Node.isFunctionDeclaration(fn)) return fn.getName();
  if (!isFn(fn)) return undefined;
  const parent = fn.getParent();
  if (parent && (Node.isPropertyDeclaration(parent) || Node.isVariableDeclaration(parent))) return parent.getName();
  return undefined;
}

/** What a local name stands for: a variable alias, a destructured control or a loop parameter. */
function resolveName(name: string, from: Node, depth: number): Resolved {
  for (let scope: Node | undefined = from.getParent(); scope; scope = scope.getParent()) {
    if (Node.isClassDeclaration(scope)) break;
    if (Node.isBlock(scope) || Node.isCaseClause(scope)) {
      for (const stmt of scope.getStatements()) {
        if (!Node.isVariableStatement(stmt)) continue;
        for (const decl of stmt.getDeclarations()) {
          const nameNode = decl.getNameNode();
          const init = decl.getInitializer();
          // Declared here from something that cannot be followed, such as a method's result.
          if (Node.isIdentifier(nameNode) && nameNode.getText() === name) return (init && resolveRef(init, depth + 1)) || 'unknown-receiver';
          if (Node.isObjectBindingPattern(nameNode)) {
            const element = nameNode.getElements().find((e) => e.getName() === name);
            if (!element) continue;
            const target = init && unwrap(init);
            if (!target || !Node.isPropertyAccessExpression(target) || target.getName() !== 'controls') return undefined;
            const base = resolveRef(target, depth + 1);
            const key = element.getPropertyNameNode()?.getText() ?? name;
            return typeof base === 'object' ? { root: base.root, path: [...base.path, key] } : base;
          }
        }
      }
    }
    if (Node.isForOfStatement(scope)) {
      const initializer = scope.getInitializer();
      if (Node.isVariableDeclarationList(initializer) && initializer.getDeclarations().some((x) => x.getName() === name)) {
        const list = unwrap(scope.getExpression());
        const base = Node.isPropertyAccessExpression(list) && list.getName() === 'controls' ? resolveRef(list, depth + 1) : undefined;
        return typeof base === 'object' ? { root: base.root, path: [...base.path, '*'] } : 'unknown-receiver';
      }
    }
    if (isFn(scope) || Node.isMethodDeclaration(scope) || Node.isFunctionDeclaration(scope) || Node.isConstructorDeclaration(scope) || Node.isSetAccessorDeclaration(scope)) {
      const params = (scope as unknown as { getParameters(): { getName(): string; getTypeNode(): Node | undefined; getStart(): number }[] }).getParameters();
      const index = params.findIndex((p) => p.getName() === name);
      if (index < 0) continue;
      // `prefill(form: FormGroup)`: whatever its callers pass in.
      const member = declaredName(scope);
      if (member) {
        const root = `arg:${member}:${index}`;
        const param = params[index]!;
        if (!ctx.params.has(root)) {
          ctx.params.set(root, { name, member, line: lineAt(from.getSourceFile(), param.getStart()), typed: FORM_TYPE.test(param.getTypeNode()?.getText() ?? '') });
        }
        return { root, path: [] };
      }
      // `this.items.controls.forEach(c => ...)`: the parameter is an element of that control.
      const call = scope.getParent();
      if (isFn(scope) && call && Node.isCallExpression(call)) {
        const callee = call.getExpression();
        if (Node.isPropertyAccessExpression(callee) && ITERATORS.has(callee.getName())) {
          const list = unwrap(callee.getExpression());
          if (Node.isPropertyAccessExpression(list) && list.getName() === 'controls') {
            const base = resolveRef(list, depth + 1);
            if (typeof base === 'object') return { root: base.root, path: [...base.path, '*'] };
          }
        }
      }
      return 'unknown-receiver';
    }
  }
  return undefined;
}

/** The control an expression points at, judged from syntax. */
function resolveRef(expr: Node, depth = 0): Resolved {
  if (depth > 6) return undefined;
  const n = unwrap(expr);
  if (Node.isPropertyAccessExpression(n)) {
    const target = unwrap(n.getExpression());
    if (target.getKind() === SyntaxKind.ThisKeyword) return { root: n.getName(), path: [] };
    if (n.getName() === 'controls') return resolveRef(target, depth + 1);
    if (Node.isPropertyAccessExpression(target) && target.getName() === 'controls') {
      const base = resolveRef(target, depth + 1);
      return typeof base === 'object' ? { root: base.root, path: [...base.path, n.getName()] } : base;
    }
    return undefined;
  }
  if (Node.isElementAccessExpression(n)) {
    const target = unwrap(n.getExpression());
    if (!Node.isPropertyAccessExpression(target) || target.getName() !== 'controls') return undefined;
    const base = resolveRef(target, depth + 1);
    const arg = n.getArgumentExpression();
    const key = literal(arg) ?? (arg?.getKind() === SyntaxKind.NumericLiteral ? '*' : '?');
    return typeof base === 'object' ? { root: base.root, path: [...base.path, key] } : base;
  }
  if (Node.isCallExpression(n)) {
    const callee = n.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) return undefined;
    const method = callee.getName();
    if (!n.getArguments().length && callee.getExpression().getKind() === SyntaxKind.ThisKeyword && ctx.signalInputs.has(method)) {
      return { root: method, path: [] };
    }
    if (method !== 'get' && method !== 'at') return undefined;
    const base = resolveRef(callee.getExpression(), depth + 1);
    if (typeof base !== 'object') return base;
    return { root: base.root, path: [...base.path, ...(method === 'at' ? ['*'] : pathOf(n.getArguments()[0]))] };
  }
  if (Node.isIdentifier(n)) return resolveName(n.getText(), n, depth);
  return undefined;
}

/** Every expression a function can return, not counting functions nested inside it. */
function returns(fn: Node): Node[] {
  const body = (fn as unknown as { getBody?(): Node | undefined }).getBody?.();
  if (!body) return [];
  if (!Node.isBlock(body)) return [body];
  const out: Node[] = [];
  body.forEachDescendant((n, traversal) => {
    if (isFn(n) || Node.isFunctionDeclaration(n)) traversal.skip();
    else if (Node.isReturnStatement(n)) {
      const value = n.getExpression();
      if (value) out.push(value);
    }
  });
  return out;
}

/** The initializer of a local `const x = ...` visible from a node. */
function localValue(name: string, from: Node): Node | undefined {
  for (let scope = from.getParent(); scope && !Node.isClassDeclaration(scope); scope = scope.getParent()) {
    if (!Node.isBlock(scope) && !Node.isCaseClause(scope)) continue;
    for (const statement of scope.getStatements()) {
      if (!Node.isVariableStatement(statement)) continue;
      const found = statement.getDeclarations().find((x) => x.getName() === name);
      if (found) return found.getInitializer();
    }
  }
  return undefined;
}

const MAX_CANDIDATES = 8;

/**
 * Every control an expression can stand for: through a method of the class, `a ? b : c`, `a ?? b` or
 * `[a, b][i]`. Undefined unless all of the possibilities can be named.
 */
function candidates(cls: ClassDeclaration, expr: Node, depth = 0): FormRef[] | undefined {
  if (depth > 5) return undefined;
  const n = unwrap(expr);
  const direct = resolveRef(n);
  if (typeof direct === 'object') return [direct];
  let options: Node[] = [];
  if (Node.isConditionalExpression(n)) options = [n.getWhenTrue(), n.getWhenFalse()];
  else if (Node.isBinaryExpression(n) && ['??', '||'].includes(n.getOperatorToken().getText())) options = [n.getLeft(), n.getRight()];
  else if (Node.isElementAccessExpression(n)) {
    const list = unwrap(n.getExpression()).asKind(SyntaxKind.ArrayLiteralExpression)?.getElements();
    const index = n.getArgumentExpression()?.asKind(SyntaxKind.NumericLiteral)?.getLiteralValue();
    options = list ? (index === undefined ? list : list.slice(index, index + 1)) : [];
  } else if (Node.isCallExpression(n)) {
    const name = /^this\.(\w+)$/.exec(n.getExpression().getText())?.[1];
    const method = name ? cls.getInstanceMethod(name) : undefined;
    options = method ? returns(method) : [];
  } else if (Node.isIdentifier(n)) {
    const value = localValue(n.getText(), n);
    options = value ? [value] : [];
  }
  if (!options.length) return undefined;
  const found = new Map<string, FormRef>();
  for (const option of options) {
    const refs = candidates(cls, option, depth + 1);
    if (!refs) return undefined;
    for (const ref of refs) found.set([ref.root, ...ref.path].join('.'), ref);
  }
  return found.size <= MAX_CANDIDATES ? [...found.values()] : undefined;
}

/** A parameter or method declared as a form type: any operation on it is a form operation. */
function typedAsForm(cls: ClassDeclaration, expr: Node): boolean {
  const n = unwrap(expr);
  if (Node.isCallExpression(n)) {
    const name = /^this\.(\w+)$/.exec(n.getExpression().getText())?.[1];
    return FORM_TYPE.test((name && cls.getInstanceMethod(name)?.getReturnTypeNode()?.getText()) || '');
  }
  if (!Node.isIdentifier(n)) return false;
  for (let scope: Node | undefined = n.getParent(); scope && !Node.isClassDeclaration(scope); scope = scope.getParent()) {
    const params = (scope as unknown as { getParameters?(): { getName(): string; getTypeNode(): Node | undefined }[] }).getParameters?.();
    const param = params?.find((p) => p.getName() === n.getText());
    if (param) return FORM_TYPE.test(param.getTypeNode()?.getText() ?? '');
  }
  return false;
}

/** `new FormGroup(...)` or `this.fb.group(...)`: what is created, with its arguments. */
function creationOf(n: Node, fields: Map<string, string>): { kind: ControlDecl['kind']; args: Node[] } | undefined {
  if (Node.isNewExpression(n)) {
    const kind = CLASS_KINDS[n.getExpression().getText()];
    return kind ? { kind, args: n.getArguments() as Node[] } : undefined;
  }
  if (!Node.isCallExpression(n)) return undefined;
  const callee = n.getExpression();
  if (!Node.isPropertyAccessExpression(callee)) return undefined;
  const kind = BUILDER_KINDS[callee.getName()];
  if (!kind) return undefined;
  let target = callee.getExpression();
  if (Node.isPropertyAccessExpression(target) && target.getName() === 'nonNullable') target = target.getExpression();
  let type: string | undefined;
  if (Node.isPropertyAccessExpression(target) && target.getExpression().getKind() === SyntaxKind.ThisKeyword) type = fields.get(target.getName());
  else if (Node.isIdentifier(target)) {
    const name = target.getText();
    type = n.getFirstAncestorByKind(SyntaxKind.Constructor)?.getParameter(name)?.getTypeNode()?.getText();
  } else type = receiverOf(callee, fields)?.type;
  return type && BUILDERS.has(type.replace(/<.*$/, '')) ? { kind, args: n.getArguments() as Node[] } : undefined;
}

/** The expression a method or arrow hands back. */
function returned(fn: Node): Node | undefined {
  const body = (fn as unknown as { getBody?(): Node | undefined }).getBody?.();
  if (!body) return undefined;
  if (!Node.isBlock(body)) return body;
  return body.getStatements().find(Node.isReturnStatement)?.getExpression();
}

/** The validators in a control's second argument, which may be an options object. */
function validatorsOf(arg: Node | undefined): string | undefined {
  const options = arg && unwrap(arg).asKind(SyntaxKind.ObjectLiteralExpression);
  if (!options) return arg && short(arg.getText());
  const found = ['validators', 'asyncValidators'].flatMap((name) => {
    const value = options.getProperty(name)?.asKind(SyntaxKind.PropertyAssignment)?.getInitializer();
    return value ? [value.getText()] : [];
  });
  return found.length ? short(found.join(', ')) : undefined;
}

/** Walks a form's creation expression into a flat list of controls. */
function readTree(cls: ClassDeclaration, fields: Map<string, string>, expr: Node, form: FormRootDecl, path: string[], line: number, depth = 0): boolean {
  if (depth > 12) return false;
  const sf = cls.getSourceFile();
  const add = (kind: ControlDecl['kind'], argument?: Node) => {
    if (form.controls.some((c) => c.path.join('.') === path.join('.'))) return;
    const validators = validatorsOf(argument);
    form.controls.push({ path, kind, line, ...(validators ? { validators } : {}) });
  };
  const n = unwrap(expr);
  const created = creationOf(n, fields);
  if (created) {
    const [first, second] = created.args;
    add(created.kind, created.kind === 'control' ? second : undefined);
    if (created.kind === 'group' || created.kind === 'record') {
      const obj = first && unwrap(first).asKind(SyntaxKind.ObjectLiteralExpression);
      if (first && !obj) form.dynamic = true;
      for (const p of obj?.getProperties() ?? []) {
        const at = lineAt(sf, p.getStart());
        if (Node.isPropertyAssignment(p)) {
          const name = p.getName().replace(/^['"]|['"]$/g, '');
          if (name.startsWith('[')) form.dynamic = true;
          else readTree(cls, fields, p.getInitializerOrThrow(), form, [...path, name], at, depth + 1);
        } else if (Node.isShorthandPropertyAssignment(p)) {
          form.controls.push({ path: [...path, p.getName()], kind: 'control', line: at });
        } else form.dynamic = true;
      }
    } else if (created.kind === 'array' && first) {
      const items = unwrap(first);
      const array = items.asKind(SyntaxKind.ArrayLiteralExpression);
      let element: Node | undefined = array?.getElements()[0];
      if (Node.isCallExpression(items)) {
        const mapper = items.getArguments()[0];
        if (mapper && isFn(mapper)) element = returned(mapper);
      }
      if (element) readTree(cls, fields, element, form, [...path, '*'], lineAt(sf, element.getStart()), depth + 1);
    }
    return true;
  }
  // `address: this.buildAddress()`
  if (Node.isCallExpression(n)) {
    const name = /^this\.(\w+)$/.exec(n.getExpression().getText())?.[1];
    const method = name ? cls.getInstanceMethod(name) : undefined;
    const result = method && returned(method);
    if (result) return readTree(cls, fields, result, form, path, line, depth + 1);
  }
  if (!path.length) return false;
  // Builder shorthand: `name: ['', Validators.required]` or `name: ''`.
  add('control', n.asKind(SyntaxKind.ArrayLiteralExpression)?.getElements()[1]);
  return true;
}

/** The class member a node belongs to. */
export function memberName(n: Node, cls: ClassDeclaration): string {
  let current: Node = n;
  while (current.getParent() && current.getParent() !== cls) current = current.getParentOrThrow();
  if (Node.isConstructorDeclaration(current)) return 'constructor';
  return (current as unknown as { getName?(): string }).getName?.() ?? '<class>';
}

/** The innermost `if` / `case` around a node, inside its member. */
export function conditionOf(n: Node): string | undefined {
  for (let child: Node = n, p = n.getParent(); p && !Node.isClassDeclaration(p) && !Node.isSourceFile(p); child = p, p = p.getParent()) {
    if (Node.isIfStatement(p)) {
      if (child === p.getThenStatement()) return `if (${short(p.getExpression().getText())})`;
      if (child === p.getElseStatement()) return `else of if (${short(p.getExpression().getText())})`;
    }
    if (Node.isCaseClause(p)) return `case ${short(p.getExpression().getText(), 40)}`;
  }
  return undefined;
}

/** `if (x) return;` lines before a node in its own function: reaching the node means none applied. */
export function earlyExits(n: Node): string[] {
  const out: string[] = [];
  for (let child: Node = n, p = n.getParent(); p && !Node.isClassDeclaration(p); child = p, p = p.getParent()) {
    if (isFn(p) || Node.isMethodDeclaration(p) || Node.isFunctionDeclaration(p)) break;
    if (!Node.isBlock(p) && !Node.isCaseClause(p)) continue;
    const before: string[] = [];
    for (const statement of p.getStatements()) {
      if (statement === child) break;
      if (!Node.isIfStatement(statement) || statement.getElseStatement()) continue;
      const then = statement.getThenStatement();
      const last = Node.isBlock(then) ? then.getStatements().at(-1) : then;
      const exit = last && (Node.isReturnStatement(last) ? 'return' : Node.isThrowStatement(last) ? 'throw' : undefined);
      if (exit) before.push(`if (${short(statement.getExpression().getText(), 40)}) ${exit}`);
    }
    out.unshift(...before);
  }
  return out.slice(-3);
}

/** `a.b().pipe(x)` -> `a.b()`, for naming the stream a callback belongs to. */
function streamName(callee: Node): string {
  let source = Node.isPropertyAccessExpression(callee) ? callee.getExpression() : callee;
  while (Node.isCallExpression(source)) {
    const inner = source.getExpression();
    if (Node.isPropertyAccessExpression(inner) && inner.getName() === 'pipe') source = inner.getExpression();
    else break;
  }
  return short(source.getText().replace(/\s*\n\s*\./g, '.').replace(/^this\./, ''), 50);
}

/** What the stream did to run this callback. */
function outcome(fn: Node, call: Node, method: string): string {
  const parent = fn.getParent();
  const key = parent && Node.isPropertyAssignment(parent) ? parent.getName() : undefined;
  const position = (call.asKindOrThrow(SyntaxKind.CallExpression).getArguments() as Node[]).indexOf(fn);
  if (method === 'catchError' || key === 'error' || (method === 'subscribe' && position === 1)) return 'fails';
  if (key === 'complete' || (method === 'subscribe' && position === 2)) return 'completes';
  return method === 'finalize' ? 'finishes' : 'emits';
}

/** Why a callback runs, for the callbacks that are not a form stream. */
function asyncVia(fn: Node, sf: SourceFile): FormVia | undefined {
  let call = fn.getParent();
  // `subscribe({ next: ... })`
  if (call && Node.isPropertyAssignment(call)) call = call.getParent()?.getParent();
  if (!call || !Node.isCallExpression(call)) return undefined;
  const line = lineAt(sf, call.getStart());
  const callee = call.getExpression();
  const text = callee.getText();
  if (TIMERS.has(text)) return { kind: 'timer', label: `${text} callback`, line };
  if (text === 'effect' || text === 'afterNextRender' || text === 'afterRender') return { kind: 'effect', label: `${text}()`, line };
  if (Node.isPropertyAccessExpression(callee)) {
    if (callee.getName() === 'subscribe') return { kind: 'async', label: `${streamName(callee)} ${outcome(fn, call, 'subscribe')}`, line };
    if (callee.getName() === 'then') return { kind: 'async', label: `${streamName(callee)} resolves`, line };
  }
  // an operator inside `.pipe(...)`
  const pipe = call.getParent();
  if (pipe && Node.isCallExpression(pipe)) {
    const outer = pipe.getExpression();
    if (Node.isPropertyAccessExpression(outer) && outer.getName() === 'pipe') return { kind: 'async', label: `${streamName(outer)} ${outcome(fn, call, text)}`, line };
  }
  return undefined;
}

export type Callbacks = Map<object, number[]>;

/** Where a node runs: its member (or function) and, inside a callback, what runs the callback. */
export function contextIn(n: Node, container: Node, member: string, callbacks: Callbacks): FormContext {
  const sf = container.getSourceFile();
  let other: FormVia | undefined;
  for (let p: Node | undefined = n; p && p !== container; p = p.getParent()) {
    const ids = callbacks.get(p.compilerNode);
    if (ids) return { member, via: { kind: 'listener', ids } };
    if (!other && isFn(p) && p !== container) other = asyncVia(p, sf);
  }
  return { member, ...(other ? { via: other } : {}) };
}

function contextOf(n: Node, cls: ClassDeclaration, callbacks: Callbacks): FormContext {
  return contextIn(n, cls, memberName(n, cls), callbacks);
}

/** What a call hands over, when an argument is a form: one pass per argument and possible control. */
function passesOf(call: Node, to: string, local: boolean, context: () => FormContext, cls?: ClassDeclaration): FormPass[] {
  const out: FormPass[] = [];
  const line = lineAt(call.getSourceFile(), call.getStart());
  (call.asKindOrThrow(SyntaxKind.CallExpression).getArguments() as Node[]).forEach((arg, index) => {
    if (isFn(arg)) return;
    const ref = resolveRef(arg);
    const refs = typeof ref === 'object' ? [ref] : cls ? candidates(cls, arg) : undefined;
    for (const r of refs ?? []) {
      out.push({ to, ...(local ? { local } : {}), index, ref: r, ...(refs!.length > 1 ? { maybe: true } : {}), line, context: context() });
    }
  });
  return out;
}

/** Text that suggests form code, for files without an `@angular/forms` import (helpers, services). */
export const FORMISH = /valueChanges|statusChanges|patchValue|setValue|markAll|markAs[A-Z]|\.controls\b|setValidators|addControl|\bFormGroup\b|\bFormArray\b|\bAbstractControl\b/;
const INPUT_CALL = /^(?:input|model)(?:\.required)?\s*(?:<[\s\S]*>)?\s*\(/;

/** Turns the parameters operations were seen on into `FormParam`s. */
function paramsSeen(forms: { ops: FormOp[]; listeners: FormListener[]; passes: FormPass[] }, used: Set<string>): FormParam[] {
  const out: FormParam[] = [];
  for (const [root, p] of ctx.params) {
    const ops = forms.ops.filter((o) => o.ref.root === root);
    const formish = p.typed || used.has(root) || ops.some((o) => o.ref.path.length > 0) || forms.listeners.some((l) => l.ref.root === root);
    out.push({ root, name: p.name, member: p.member, line: p.line, formish, report: formish || ops.some((o) => REPORT_UNRESOLVED.has(o.op)) });
  }
  return out;
}

/**
 * Follows `x.valueChanges.pipe(...).subscribe(...)` outwards and returns the callbacks that run when
 * the stream emits, the operator names, and the end of the chain.
 */
export function followStream(access: Node): { callbacks: Node[]; methodRefs: Node[]; operators: string[]; top: Node } {
  const callbacks: Node[] = [];
  const methodRefs: Node[] = [];
  const operators: string[] = [];
  const take = (arg: Node) => {
    if (isFn(arg)) callbacks.push(arg);
    else if (Node.isObjectLiteralExpression(arg)) {
      for (const p of arg.getProperties()) {
        if (Node.isMethodDeclaration(p)) callbacks.push(p);
        else if (Node.isPropertyAssignment(p)) take(p.getInitializerOrThrow());
      }
    } else if (/^this\.\w+(\.bind\(this\))?$/.test(arg.getText())) methodRefs.push(arg);
  };
  let top = access;
  for (;;) {
    let parent = top.getParent();
    if (!parent) break;
    if (Node.isNonNullExpression(parent)) {
      top = parent;
      continue;
    }
    const call = parent.getParent();
    if (Node.isPropertyAccessExpression(parent) && parent.getExpression() === top && call && Node.isCallExpression(call)) {
      for (const arg of call.getArguments() as Node[]) {
        if (parent.getName() === 'pipe' && Node.isCallExpression(arg)) {
          operators.push(arg.getExpression().getText());
          for (const inner of arg.getArguments() as Node[]) take(inner);
        } else if (parent.getName() === 'subscribe') take(arg);
      }
      top = call;
      continue;
    }
    // `combineLatest([a.valueChanges, b.valueChanges])`
    if (Node.isArrayLiteralExpression(parent)) parent = parent.getParent();
    if (parent && Node.isCallExpression(parent) && COMBINERS.has(parent.getExpression().getText())) {
      top = parent;
      continue;
    }
    break;
  }
  return { callbacks, methodRefs, operators, top };
}

function analyseClass(cls: ClassDeclaration, fields: Map<string, string>, templates: TemplateEntry[]): ClassForms | undefined {
  const sf = cls.getSourceFile();
  ctx.params = new Map();
  /** `@Input() form` and `group = input.required<FormGroup>()`: possibly a form from the parent. */
  const inputs = new Map<string, { line: number; typed: boolean }>();
  ctx.signalInputs = new Set();
  for (const p of cls.getProperties()) {
    const init = p.getInitializer()?.getText() ?? '';
    const signal = INPUT_CALL.test(init);
    if (!signal && !p.getDecorator('Input')) continue;
    if (signal) ctx.signalInputs.add(p.getName());
    inputs.set(p.getName(), { line: lineAt(sf, p.getStart()), typed: FORM_TYPE.test(`${p.getTypeNode()?.getText() ?? ''} ${signal ? init.slice(0, 200) : ''}`) });
  }
  const owner = cls.getName() ?? '<anonymous>';
  const line = (n: Node) => lineAt(sf, n.getStart());
  const roots = new Map<string, FormRootDecl>();
  const aliases: Record<string, FormRef> = {};
  /** Names that syntax shows to hold a form, without showing how it was built. */
  const typed = new Map<string, number>();

  const addTree = (name: string, value: Node, at: number) => {
    const form = roots.get(name) ?? { name, line: at, controls: [] };
    if (readTree(cls, fields, value, form, [], at)) roots.set(name, form);
  };
  const addAlias = (name: string, value: Node) => {
    const ref = resolveRef(value);
    if (typeof ref === 'object' && ref.root !== name && ref.path.length) aliases[name] = ref;
  };

  for (const p of cls.getProperties()) {
    const init = p.getInitializer();
    if (init && !isFn(init)) {
      addTree(p.getName(), init, line(p));
      addAlias(p.getName(), init);
    }
    if (FORM_TYPE.test(p.getTypeNode()?.getText() ?? '')) typed.set(p.getName(), line(p));
  }
  for (const ctor of cls.getConstructors()) {
    for (const param of ctor.getParameters()) {
      if (FORM_TYPE.test(param.getTypeNode()?.getText() ?? '')) typed.set(param.getName(), line(param));
    }
  }
  for (const accessor of [...cls.getGetAccessors(), ...cls.getSetAccessors()]) {
    const type = Node.isGetAccessorDeclaration(accessor)
      ? accessor.getReturnTypeNode()?.getText()
      : accessor.getParameters()[0]?.getTypeNode()?.getText();
    const value = Node.isGetAccessorDeclaration(accessor) ? returned(accessor) : undefined;
    if (value) addAlias(accessor.getName(), value);
    if (!aliases[accessor.getName()] && FORM_TYPE.test(type ?? '')) typed.set(accessor.getName(), line(accessor));
  }

  const calls: Node[] = [];
  const accesses: Node[] = [];
  const assignments: Node[] = [];
  cls.forEachDescendant((n) => {
    if (Node.isCallExpression(n)) calls.push(n);
    else if (Node.isPropertyAccessExpression(n)) accesses.push(n);
    else if (Node.isBinaryExpression(n) && n.getOperatorToken().getKind() === SyntaxKind.EqualsToken) assignments.push(n);
  });

  const created: { name: string; node: Node }[] = [];
  for (const node of assignments) {
    const assign = node.asKindOrThrow(SyntaxKind.BinaryExpression);
    const name = /^this\.(\w+)$/.exec(assign.getLeft().getText())?.[1];
    if (!name) continue;
    const before = roots.get(name)?.controls.length;
    addTree(name, assign.getRight(), line(assign));
    addAlias(name, assign.getRight());
    if (roots.has(name) && (before !== undefined || creationOf(unwrap(assign.getRight()), fields) || roots.get(name)!.controls.length)) {
      created.push({ name, node: assign });
    }
  }

  // ---- streams ----
  const callbacks: Callbacks = new Map();
  const found: { listener: Omit<FormListener, 'context'>; node: Node; methodRefs: Node[] }[] = [];
  const used = new Set<string>();
  for (const access of accesses) {
    const pa = access.asKindOrThrow(SyntaxKind.PropertyAccessExpression);
    const stream = pa.getName();
    if (!STREAMS.has(stream)) continue;
    const ref = resolveRef(pa.getExpression());
    if (typeof ref !== 'object') continue;
    // `events` is a common name; `valueChanges` and `statusChanges` only exist on forms.
    if (stream !== 'events') used.add(ref.root);
    const chain = followStream(pa);
    const id = found.length;
    for (const fn of chain.callbacks) callbacks.set(fn.compilerNode, [...(callbacks.get(fn.compilerNode) ?? []), id]);
    found.push({
      listener: { id, ref, stream: stream as FormListener['stream'], line: line(pa), end: lineAt(sf, chain.top.getEnd()), operators: chain.operators },
      node: pa,
      methodRefs: chain.methodRefs,
    });
  }

  // ---- operations and calls between members ----
  const forms: ClassForms = { owner, roots: [], aliases, ops: [], listeners: [], calls: [], unresolved: [], passes: [], params: [] };
  const own = new Set([...cls.getProperties().map((p) => p.getName())]);
  const added = new Map<FormOp, Node[]>();
  const methods = new Set(cls.getMethods().map((m) => m.getName()));
  for (const node of calls) {
    const call = node.asKindOrThrow(SyntaxKind.CallExpression);
    const callee = call.getExpression();
    const text = callee.getText();
    const local = /^(?:this|super)\.(\w+)$/.exec(text)?.[1];
    const contextFn = () => contextOf(call, cls, callbacks);
    if (call.getArguments().length) {
      if (local) forms.passes.push(...passesOf(call, local, true, contextFn, cls));
      else {
        const target = Node.isIdentifier(callee) ? text : (() => {
          const r = receiverOf(callee, fields);
          return r?.type ? `${r.type.replace(/<.*$/, '')}.${r.method}` : undefined;
        })();
        if (target) forms.passes.push(...passesOf(call, target, false, contextFn, cls));
      }
    }
    if (local) {
      if (!own.has(local) || methods.has(local) || cls.getProperty(local)?.getInitializer()?.getKind() === SyntaxKind.ArrowFunction) {
        forms.calls.push({ to: local, line: line(call), context: contextOf(call, cls, callbacks) });
      }
      continue;
    }
    // `.subscribe(this.refresh)` or `setTimeout(this.refresh)`
    for (const arg of call.getArguments() as Node[]) {
      const passed = /^this\.(\w+)(?:\.bind\(this\))?$/.exec(arg.getText())?.[1];
      if (passed && methods.has(passed) && !found.some((f) => f.methodRefs.includes(arg))) {
        forms.calls.push({ to: passed, line: line(arg), context: contextOf(arg, cls, callbacks) });
      }
    }
    if (!Node.isPropertyAccessExpression(callee) || !OPS.has(callee.getName())) continue;
    const op = callee.getName();
    let receiver = resolveRef(callee.getExpression());
    // `this.currentGroup().disable()`
    const target = unwrap(callee.getExpression());
    if (!receiver && Node.isCallExpression(target) && /^this\.\w+$/.test(target.getExpression().getText())) receiver = 'unknown-receiver';
    // A receiver that is not a control by itself may still be one of a known few.
    const several = typeof receiver === 'object' ? undefined : candidates(cls, callee.getExpression());
    if (!several && typeof receiver !== 'object') {
      const typedForm = typedAsForm(cls, callee.getExpression());
      if (typedForm || (receiver === 'unknown-receiver' && REPORT_UNRESOLVED.has(op))) {
        forms.unresolved.push({ op, line: line(call), member: memberName(call, cls), receiver: short(callee.getExpression().getText(), 40) });
      }
      continue;
    }
    const receivers = several ?? [receiver as FormRef];
    if (FORM_ONLY.has(op)) for (const r of receivers) used.add(r.root);
    const args = call.getArguments() as Node[];
    const silent = args.some((a) => /\bemitEvent\s*:\s*false\b/.test(a.getKind() === SyntaxKind.ObjectLiteralExpression ? a.getText() : ''));
    const keys =
      op === 'patchValue'
        ? args[0]
            ?.asKind(SyntaxKind.ObjectLiteralExpression)
            ?.getProperties()
            .map((p) => (Node.isPropertyAssignment(p) || Node.isShorthandPropertyAssignment(p) ? p.getName().replace(/^['"]|['"]$/g, '') : undefined))
        : undefined;
    const condition = conditionOf(call);
    const after = earlyExits(call);
    const context = contextOf(call, cls, callbacks);
    for (const target of receivers) {
      const ref = NAMED_CHILD_OPS.has(op) ? { root: target.root, path: [...target.path, literal(args[0]) ?? '?'] } : target;
      const record: FormOp = {
        ref,
        op,
        line: line(call),
        context,
        ...(condition ? { condition } : {}),
        ...(after.length ? { after } : {}),
        ...(receivers.length > 1 ? { maybe: true } : {}),
        ...(silent ? { silent } : {}),
        ...(keys?.length && keys.every((k) => k !== undefined) ? { keys: keys as string[] } : {}),
      };
      forms.ops.push(record);
      added.set(record, args);
    }
  }

  // `this.rows.push(this.rowGroup())`: the pushed group is what the array holds.
  for (const op of forms.ops) {
    const index = op.op === 'push' ? 0 : op.op === 'insert' || NAMED_CHILD_OPS.has(op.op) ? 1 : undefined;
    if (index === undefined) continue;
    let ref = op.ref;
    for (let i = 0; i < 5 && aliases[ref.root]; i++) ref = { root: aliases[ref.root]!.root, path: [...aliases[ref.root]!.path, ...ref.path] };
    const form = roots.get(ref.root);
    const value = form && added.get(op)?.[index];
    if (!form || !value) continue;
    const path = NAMED_CHILD_OPS.has(op.op) ? ref.path : [...ref.path, '*'];
    // Only a recognisable group or control; a variable or a literal says nothing about the shape.
    const n = unwrap(value);
    if (path.includes('?') || !(creationOf(n, fields) || /^this\.\w+\(/.test(n.getText()))) continue;
    readTree(cls, fields, n, form, path, line(n));
  }

  // A form rebuilt or assigned inside a method is a change too.
  for (const { name, node } of created) {
    const condition = conditionOf(node);
    const after = earlyExits(node);
    forms.ops.push({
      ref: { root: name, path: [] },
      op: 'assign',
      line: line(node),
      context: contextOf(node, cls, callbacks),
      ...(condition ? { condition } : {}),
      ...(after.length ? { after } : {}),
    });
  }

  for (const { listener, node, methodRefs } of found) {
    forms.listeners.push({ ...listener, context: contextOf(node, cls, callbacks) });
    for (const arg of methodRefs) {
      const to = /^this\.(\w+)/.exec(arg.getText())![1]!;
      forms.calls.push({ to, line: line(arg), context: { member: memberName(arg, cls), via: { kind: 'listener', ids: [listener.id] } } });
    }
  }

  // An input is a form when it is typed as one, used as one, or bound as one in the template.
  const boundInTemplate = new Set(
    templates.flatMap((t) => [...(t.formBindings ?? []), ...(t.formStatements ?? [])].map((b) => b.path[0]!)),
  );
  for (const [name, input] of inputs) {
    const evidence = input.typed || used.has(name) || boundInTemplate.has(name) || forms.ops.some((o) => o.ref.root === name && o.ref.path.length);
    if (evidence) typed.set(name, input.line);
  }
  for (const name of [...typed.keys(), ...used]) {
    if (!roots.has(name) && !aliases[name] && (own.has(name) || typed.has(name))) {
      roots.set(name, { name, line: typed.get(name) ?? line(cls.getProperty(name) ?? cls), controls: [] });
    }
  }
  for (const [name, root] of roots) if (inputs.has(name)) root.input = true;
  forms.roots = [...roots.values()].filter((r) => r.controls.length || typed.has(r.name) || used.has(r.name));
  forms.params = paramsSeen(forms, used);

  // A property declared here that is not a form (`this.rows.push`) is dropped; unknown names may be inherited.
  const isCandidate = (root: string) => forms.roots.some((r) => r.name === root) || !!aliases[root] || !own.has(root);
  forms.ops = forms.ops.filter((o) => isCandidate(o.ref.root)).sort((a, b) => a.line - b.line);
  forms.listeners = forms.listeners.filter((l) => isCandidate(l.ref.root));

  // Passes of things that are not forms are dropped when the model is built; keep only plausible ones here.
  forms.passes = forms.passes.filter((p) => isCandidate(p.ref.root) || p.ref.root.startsWith('arg:'));
  const relevant = forms.roots.length || forms.ops.length || forms.listeners.length || forms.unresolved.length || forms.passes.length;
  // A subclass without form code of its own can still call into a base class that has some.
  if (!relevant && !cls.getExtends()) return undefined;
  return forms;
}

/** A top-level helper such as `export function applyRules(form: FormGroup)`: what it does to its parameters. */
function analyseFunction(fn: Node, name: string): ClassForms | undefined {
  const sf = fn.getSourceFile();
  ctx.params = new Map();
  ctx.signalInputs = new Set();
  const forms: ClassForms = { owner: name, fn: true, roots: [], aliases: {}, ops: [], listeners: [], calls: [], unresolved: [], passes: [], params: [] };
  const callbacks: Callbacks = new Map();
  const used = new Set<string>();
  const context = (n: Node) => contextIn(n, fn, name, callbacks);
  const calls: Node[] = [];
  fn.forEachDescendant((n) => {
    if (Node.isCallExpression(n)) calls.push(n);
    if (!Node.isPropertyAccessExpression(n) || !STREAMS.has(n.getName())) return;
    const ref = resolveRef(n.getExpression());
    if (typeof ref !== 'object') return;
    if (n.getName() !== 'events') used.add(ref.root);
    const chain = followStream(n);
    const id = forms.listeners.length;
    for (const cb of chain.callbacks) callbacks.set(cb.compilerNode, [...(callbacks.get(cb.compilerNode) ?? []), id]);
    forms.listeners.push({
      id, ref, stream: n.getName() as FormListener['stream'], line: lineAt(sf, n.getStart()), end: lineAt(sf, chain.top.getEnd()),
      operators: chain.operators, context: { member: name },
    });
  });
  for (const node of calls) {
    const call = node.asKindOrThrow(SyntaxKind.CallExpression);
    const callee = call.getExpression();
    if (Node.isIdentifier(callee) && call.getArguments().length) forms.passes.push(...passesOf(call, callee.getText(), false, () => context(call)));
    if (!Node.isPropertyAccessExpression(callee) || !OPS.has(callee.getName())) continue;
    const ref = resolveRef(callee.getExpression());
    if (typeof ref !== 'object') continue;
    const op = callee.getName();
    if (FORM_ONLY.has(op)) used.add(ref.root);
    const args = call.getArguments() as Node[];
    const condition = conditionOf(call);
    const after = earlyExits(call);
    forms.ops.push({
      ref: NAMED_CHILD_OPS.has(op) ? { root: ref.root, path: [...ref.path, literal(args[0]) ?? '?'] } : ref,
      op,
      line: lineAt(sf, call.getStart()),
      context: context(call),
      ...(condition ? { condition } : {}),
      ...(after.length ? { after } : {}),
      ...(args.some((a) => /\bemitEvent\s*:\s*false\b/.test(Node.isObjectLiteralExpression(a) ? a.getText() : '')) ? { silent: true } : {}),
    });
  }
  // Only what happens to parameters matters: anything else is the function's own business.
  forms.ops = forms.ops.filter((o) => o.ref.root.startsWith('arg:'));
  forms.listeners = forms.listeners.filter((l) => l.ref.root.startsWith('arg:'));
  forms.passes = forms.passes.filter((p) => p.ref.root.startsWith('arg:'));
  forms.params = paramsSeen(forms, used);
  return forms.ops.length || forms.listeners.length || forms.passes.length ? forms : undefined;
}

/** Top-level functions, including `export const f = (form) => ...`. */
function functionsOf(sf: SourceFile): { node: Node; name: string }[] {
  const out: { node: Node; name: string }[] = [];
  for (const f of sf.getFunctions()) if (f.getName()) out.push({ node: f, name: f.getName()! });
  for (const statement of sf.getVariableStatements()) {
    for (const decl of statement.getDeclarations()) {
      const init = decl.getInitializer();
      if (init && isFn(init)) out.push({ node: init, name: decl.getName() });
    }
  }
  return out;
}

/** Reactive form facts: control trees, every change to a control, and every listener on one. */
export const formTraceDetector: Detector = {
  name: 'form-trace',
  run({ sourceFile, entry, shared }) {
    const usesForms = sourceFile.getImportDeclarations().some((i) => i.getModuleSpecifierValue() === '@angular/forms');
    const formish = usesForms || FORMISH.test(sourceFile.getFullText());
    const out: ClassForms[] = [];
    for (const cls of sourceFile.getClasses()) {
      // Without form code in the file, only a subclass can be working with an inherited form.
      if (!formish && !cls.getExtends()) continue;
      const name = cls.getName() ?? '<anonymous>';
      const forms = analyseClass(cls, shared.fields.get(name) ?? new Map(), entry.templates.filter((t) => t.owner === name));
      if (forms) out.push(forms);
    }
    if (formish) {
      for (const { node, name } of functionsOf(sourceFile)) {
        const forms = analyseFunction(node, name);
        if (forms) out.push(forms);
      }
    }
    if (out.length) entry.forms = out;
  },
};
