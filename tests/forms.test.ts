import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildMap, type BuildResult } from '../src/build.js';
import { buildGraph, reach, type Graph } from '../src/graph/build-graph.js';
import { renderOutputs } from '../src/output/write.js';
import { buildForms, controlName, findControls, findLoops, renderFormsDoc, renderTrace, traceControl, type FormModel } from '../src/trace.js';

let result: BuildResult;
let models: FormModel[];
beforeAll(async () => {
  result = await buildMap({ root: path.resolve(__dirname, 'fixtures', 'forms-app') });
  models = buildForms(result.entries);
});

const trace = (query: string) => {
  const matches = findControls(models, query);
  expect(matches.map((m) => controlName(m.control))).toHaveLength(1);
  return { model: matches[0]!.model, ...traceControl(matches[0]!.model, matches[0]!.control) };
};
/** "L19 disable <- trigger, trigger" for each direct change. */
const changes = (query: string) =>
  trace(query).changes.map((c) => `L${c.op.line} ${c.op.op} <- ${c.causes.map((x) => x.trigger).join(', ')}`);

describe('control tree', () => {
  it('reads nested groups, arrays and groups built by methods', () => {
    const model = models.find((m) => m.owner === 'ProfileComponent')!;
    expect(model.controls.filter((c) => c.line).map(controlName)).toEqual([
      'form', 'form.name', 'form.kind', 'form.emails', 'form.emails.*', 'form.emails.*.address',
      'form.emails.*.primary', 'form.address', 'form.address.street', 'form.address.zip',
    ]);
    expect(model.controls.find((c) => controlName(c) === 'form.name')!.validators).toBe('Validators.required');
  });

  it('reports a base class only through its subclasses and ignores arrays that are not forms', () => {
    expect(models.map((m) => m.owner).sort()).toEqual([
      'AddressFieldsComponent', 'CheckoutComponent', 'LoopComponent', 'OrderComponent', 'PetRowComponent', 'ProfileComponent',
      'SignupComponent', 'WizardComponent',
    ]);
    expect(models.flatMap((m) => m.ops).some((o) => o.ref.root === 'rows')).toBe(false);
  });
});

describe('changes and their triggers', () => {
  it('separates a valueChanges callback from the hook that subscribed', () => {
    expect(changes('OrderComponent.form.total')).toEqual([
      'L15 setValue <- form.qty.valueChanges',
      'L19 disable <- (blur) template L4, form.address.city.valueChanges',
    ]);
    expect(trace('OrderComponent.form.total').changes[0]!.op.silent).toBe(true);
  });

  it('follows @Input setters, aliases, loops over controls and switch cases', () => {
    expect(changes('ProfileComponent.form.name')).toEqual([
      'L28 disable <- @Input readonly set',
      'L30 enable <- @Input readonly set',
      'L82 markAsDirty <- no caller found',
    ]);
    expect(trace('ProfileComponent.form.name').changes[0]!.op.condition).toBe('if (value)');
    expect(changes('emails.*.primary')).toEqual(['L78 setValue <- (change) template L3']);
    expect(changes('ProfileComponent.form.emails')[0]).toBe('L74 push <- (click) template L4');
    expect(trace('ProfileComponent.form.address.street').changes[0]!.op.condition).toBe("case 'b'");
  });

  it('traces destructured controls through a combineLatest pipeline', () => {
    expect(changes('ProfileComponent.form.address')[0]).toBe(
      'L70 patchValue <- form.name.valueChanges, form.address.zip.valueChanges',
    );
  });

  it('names HTTP subscriptions, timers, host listeners, effects and inherited methods', () => {
    const text = renderTrace(trace('ProfileComponent.form').model, trace('ProfileComponent.form'));
    expect(text).toContain('in callback when api.load() emits (L42), set up in ngOnInit');
    expect(text).toContain('in setTimeout callback (L43)');
    expect(text).toContain('<- @HostListener(window:beforeunload)');
    expect(text).toContain('L7 disable @src/app/base-form.component.ts');
    expect(text).toContain('<- effect()');
  });

  it('includes group operations on a child, and only the keys patchValue names', () => {
    expect(trace('OrderComponent.form.qty').groupChanges.map((c) => c.op.op)).toEqual(['patchValue', 'reset']);
    expect(trace('OrderComponent.form.total').groupChanges.map((c) => c.op.op)).toEqual(['reset']);
  });

  it('lists what it cannot resolve', () => {
    const model = models.find((m) => m.owner === 'ProfileComponent')!;
    expect(model.unresolved).toEqual([expect.objectContaining({ line: 86, op: 'markAsTouched', member: 'touch' })]);
  });
});

describe('cascades', () => {
  it('does not fire listeners after emitEvent: false', () => {
    expect(trace('OrderComponent.form.total').fired).toEqual([]);
    expect(trace('ProfileComponent.form').fired.sort()).toEqual([
      'form.address.zip.valueChanges L56', 'form.kind.valueChanges L59', 'form.name.valueChanges L56',
    ]);
  });

  it('reports listeners that trigger each other', () => {
    expect(findLoops(models.find((m) => m.owner === 'LoopComponent')!)).toHaveLength(1);
    expect(findLoops(models.find((m) => m.owner === 'OrderComponent')!)).toEqual([]);
  });
});

describe('output', () => {
  it('writes a forms document and links it from the file entry', () => {
    const { files } = renderOutputs(result);
    expect(files.get('files/src/app/profile.component.ts.md')).toContain('files/src/app/profile.component.ts.forms.md');
    expect(files.get('files/src/app/loop.component.ts.forms.md')).toContain('Possible loops in LoopComponent');
    expect(files.has('files/src/app/profile.service.ts.forms.md')).toBe(false);
  });
});

describe('architecture graph', () => {
  let graph: Graph;
  beforeAll(() => {
    graph = buildGraph(result.entries);
  });
  const node = (label: string) => {
    const found = graph.nodes.filter((n) => n.label === label);
    expect(found.map((n) => n.id), label).toHaveLength(1);
    return found[0]!.id;
  };

  it('has only links between existing, unique nodes', () => {
    const ids = new Set(graph.nodes.map((n) => n.id));
    expect(ids.size).toBe(graph.nodes.length);
    expect(graph.links.filter((l) => !ids.has(l.from) || !ids.has(l.to))).toEqual([]);
  });

  it('chains a control to its listener and on to what the callback changes', () => {
    const down = reach(graph, node('OrderComponent.form.qty'), 'down');
    expect(down).toContain(node('form.qty.valueChanges'));
    expect(down).toContain(node('OrderComponent.form.total'));
  });

  it('does not show the subscribing hook as the cause of a callback change', () => {
    const up = reach(graph, node('OrderComponent.form.total'), 'up');
    expect(up).toContain(node('form.qty.valueChanges'));
    expect(up).toContain(node('OrderComponent.recalc'));
    expect(up).not.toContain(node('OrderComponent.watchQty'));
    // recalc is called inside a valueChanges callback that ngOnInit only set up.
    expect(up).not.toContain(node('OrderComponent.ngOnInit'));
    expect(up).toContain(node('OrderComponent.save'));
  });

  it('stops at a control changed with emitEvent: false', () => {
    const link = graph.links.find((l) => l.to === node('OrderComponent.form.total') && l.from === node('form.qty.valueChanges'))!;
    expect(link).toMatchObject({ kind: 'changes', stop: true });
  });

  it('keeps the operations on the control node', () => {
    const total = graph.nodes.find((n) => n.label === 'OrderComponent.form.total')!;
    expect(total.notes!.map((n) => n.text)).toEqual(expect.arrayContaining([expect.stringContaining('L19 disable in recalc')]));
  });
});

describe('large forms', () => {
  it('splits the document into an index and parts that hold every control block', () => {
    const profile = models.filter((m) => m.owner === 'ProfileComponent');
    const whole = renderFormsDoc(profile);
    const split = renderFormsDoc(profile, 30);
    expect(whole.parts).toEqual([]);
    expect(split.parts.length).toBeGreaterThan(1);
    expect(split.main).toContain('- p1: ProfileComponent.form');
    const headings = (text: string) => text.split('\n').filter((l) => l.startsWith('### '));
    expect(headings(split.main)).toEqual([]);
    expect(split.parts.flatMap((p) => headings(p.text))).toEqual(headings(whole.main));
    expect(split.main).toContain('Not resolved in ProfileComponent');
  });
});

describe('problems found on a real project', () => {
  const signup = () => models.find((m) => m.owner === 'SignupComponent')!;

  it('lists changes on a control that only a method call names, instead of dropping them', () => {
    // `current()` can only return two known controls, so L29 and L30 are listed under both; L32 stays unknown.
    expect(signup().unresolved.map((u) => `L${u.line} ${u.receiver}.${u.op}`)).toEqual(['L32 other.setValue']);
    expect(trace('SignupComponent.form.person').changes.map((c) => `L${c.op.line} ${c.op.op}`)).toEqual(['L29 markAllAsTouched', 'L30 disable']);
    expect(changes('SignupComponent.form.pets.*')).toEqual([expect.stringMatching(/^L31 enable /)]);
  });

  it('matches template inputs by their place in the form, not by name alone', () => {
    expect(trace('SignupComponent.form.person.name').userInput.map((i) => [i.line, i.uncertain])).toEqual([[3, undefined]]);
    expect(trace('SignupComponent.form.pets.*.name').userInput.map((i) => [i.line, i.uncertain])).toEqual([[7, undefined]]);
    expect(trace('SignupComponent.form.note').userInput.map((i) => i.line)).toEqual([10]);
  });

  it('does not call form options validators', () => {
    const validators = (name: string) => signup().controls.find((c) => controlName(c) === name)!.validators;
    expect(validators('form.person.name')).toBe('Validators.required');
    expect(validators('form.note')).toBeUndefined();
  });

  it('says whether an error or a value started a callback', () => {
    const query = trace('SignupComponent.form.note');
    expect(renderTrace(query.model, query)).toContain('in callback when api.load() fails');
    const root = trace('SignupComponent.form');
    expect(renderTrace(root.model, root)).toContain('in callback when api.load() emits');
  });
});

describe('edge cases', () => {
  it('shows the early returns a change comes after', () => {
    expect(trace('WizardComponent.form.agree').changes[0]!.op.after).toEqual(['if (!this.data) return', 'if (this.step > 0) throw']);
    const t = trace('WizardComponent.form.agree');
    expect(renderTrace(t.model, t)).toContain('after: if (!this.data) return; if (this.step > 0) throw');
  });

  it('reads form operations written in the template', () => {
    expect(changes('WizardComponent.form').filter((c) => c.includes('reset'))).toEqual(['L2 reset <- (click) template L2']);
    expect(changes('WizardComponent.form.one.name')).toEqual(['L4 disable <- (click) template L4']);
    const agree = trace('WizardComponent.form.agree').changes.find((c) => c.op.line === 3)!;
    expect(agree.op).toMatchObject({ op: 'setValue', silent: true, file: 'src/app/wizard.component.html' });
  });

  it('lists a change under every control a method or condition can pick', () => {
    const picked = (query: string) => trace(query).changes.map((c) => `L${c.op.line} ${c.op.op}${c.op.maybe ? ' ?' : ''}`);
    expect(picked('WizardComponent.form.one')).toEqual(['L24 markAllAsTouched ?', 'L26 disable ?']);
    expect(picked('WizardComponent.form.two')).toEqual(['L24 markAllAsTouched ?', 'L26 disable ?']);
    // A method that can only return one control is certain.
    expect(picked('WizardComponent.form.agree')).toContain('L27 enable');
  });

  it('reports any operation on a receiver typed as a form', () => {
    expect(models.find((m) => m.owner === 'WizardComponent')!.unresolved).toEqual([
      expect.objectContaining({ line: 31, op: 'reset', member: 'wipe', receiver: 'target' }),
    ]);
  });

  it('draws template operations in the architecture graph', () => {
    const graph = buildGraph(result.entries);
    const target = graph.nodes.find((n) => n.label === 'WizardComponent.form.one.name')!;
    const from = graph.links.filter((l) => l.to === target.id && l.kind === 'changes').map((l) => graph.nodes.find((n) => n.id === l.from)!);
    expect(from.map((n) => [n.kind, n.line])).toContainEqual(['event', 4]);
  });
});

describe('forms handed to other code', () => {
  const ops = (query: string) =>
    trace(query).changes.map((c) => `${c.op.op} ${c.op.file.split('/').pop()}:L${c.op.line} ${c.op.origin?.label ?? ''} <- ${c.causes.map((x) => x.trigger).join(', ')}`);

  it('follows a form into a service method, the method it calls, and a stream it subscribes to', () => {
    expect(ops('CheckoutComponent.form.address')).toEqual([
      'disable form-rules.service.ts:L7 FormRules.lockAddress <- ngOnInit',
      'enable form-rules.service.ts:L12 FormRules.watch <- form.name.valueChanges',
    ]);
    expect(ops('CheckoutComponent.form.address.zip')).toContain('setValidators form-rules.service.ts:L16 FormRules.requireZip <- ngOnInit');
    expect(trace('CheckoutComponent.form.name').listeners.map((l) => [l.listener.file, l.listener.origin?.label])).toEqual([
      ['src/app/form-rules.service.ts', 'FormRules.watch'],
    ]);
  });

  it('follows a form into an imported helper function without a forms import', () => {
    expect(trace('CheckoutComponent.form').changes.map((c) => `${c.op.op} ${c.op.origin?.label}`)).toEqual(
      expect.arrayContaining(['reset resetAll', 'markAllAsTouched resetAll']),
    );
  });

  it('follows a form into a child component bound through a signal input', () => {
    expect(ops('CheckoutComponent.form.address.zip')).toEqual(expect.arrayContaining([
      'reset address-fields.component.ts:L23 AddressFieldsComponent.clearZip <- AddressFieldsComponent: (click) template L11',
      'markAsDirty address-fields.component.ts:L19 AddressFieldsComponent.ngOnInit <- AddressFieldsComponent: ngOnInit',
    ]));
    expect(trace('CheckoutComponent.form.address.street').userInput.map((i) => [i.file, i.line])).toEqual([['src/app/address-fields.component.ts', 9]]);
    const child = models.find((m) => m.owner === 'AddressFieldsComponent')!;
    expect(child.roots[0]).toMatchObject({ name: 'group', input: true, from: [{ owner: 'CheckoutComponent', control: 'form.address', line: 3 }] });
  });

  it('follows a loop variable into a child with a decorator input and a template statement', () => {
    expect(ops('CheckoutComponent.form.pets.*')).toEqual([
      'reset pet-row.component.ts:L10 PetRowComponent template (click) <- PetRowComponent: (click) template L10',
    ]);
    expect(trace('CheckoutComponent.form.pets.*.name').userInput.map((i) => i.file)).toEqual(['src/app/pet-row.component.ts']);
  });

  it('resolves a parameter from a local call, and lists it when no caller is found', () => {
    expect(models.find((m) => m.owner === 'WizardComponent')!.unresolved).toEqual([
      expect.objectContaining({ line: 31, op: 'reset', member: 'wipe', receiver: 'target' }),
    ]);
  });

  it('draws service and child code in the graph', () => {
    const graph = buildGraph(result.entries);
    const control = graph.nodes.find((n) => n.label === 'CheckoutComponent.form.address')!;
    const from = graph.links.filter((l) => l.to === control.id && l.kind === 'changes').map((l) => graph.nodes.find((n) => n.id === l.from)!.label);
    expect(from).toEqual(expect.arrayContaining(['FormRules.lockAddress']));
    const ids = new Set(graph.nodes.map((n) => n.id));
    expect(graph.links.filter((l) => !ids.has(l.from) || !ids.has(l.to))).toEqual([]);
  });
});
