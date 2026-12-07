import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildMap, type BuildResult } from '../src/build.js';
import { renderOutputs } from '../src/output/write.js';
import { buildTriggers, findTriggers, renderTriggerBlock, type ClassTriggers } from '../src/triggers.js';

const load = async (name: string) => {
  const result = await buildMap({ root: path.resolve(__dirname, 'fixtures', name) });
  return { result, classes: buildTriggers(result.entries) };
};

let forms: { result: BuildResult; classes: ClassTriggers[] };
let state: { result: BuildResult; classes: ClassTriggers[] };
beforeAll(async () => {
  forms = await load('forms-app');
  state = await load('state-app');
});
const of = (set: { classes: ClassTriggers[] }, owner: string) => set.classes.find((c) => c.owner === owner)!;
const block = (set: { classes: ClassTriggers[] }, owner: string, trigger: string) =>
  renderTriggerBlock(of(set, owner).triggers.find((t) => t.trigger === trigger)!);

describe('by trigger', () => {
  it('lists what a template event changes, through the methods it calls', () => {
    expect(block(forms, 'OrderComponent', '(blur) template L4')).toBe(
      ['(blur) template L4', '  recalc L17', '    L19 disable form.total', '    L20 setValidators form.qty'].join('\n'),
    );
  });

  it('names what a change sets off, and nothing after emitEvent: false', () => {
    expect(block(forms, 'OrderComponent', 'form.qty.valueChanges')).toBe(
      ['form.qty.valueChanges', '  watchQty (callback)', '    L15 setValue form.total (emitEvent: false)'].join('\n'),
    );
    expect(block(forms, 'OrderComponent', 'ngOnChanges')).toContain('→ runs form.qty.valueChanges L15');
  });

  it('includes code in services, helpers and child components', () => {
    const text = of(forms, 'CheckoutComponent').triggers.map(renderTriggerBlock).join('\n');
    expect(text).toContain('ngOnInit\n  FormRules.lockAddress\n    L7 disable form.address @src/app/form-rules.service.ts');
    expect(text).toContain('save L27\n    resetAll\n      L3 reset form @src/app/form-utils.ts');
    expect(text).toContain('AddressFieldsComponent: (click) template L11\n  AddressFieldsComponent.clearZip\n');
  });

  it('mixes form changes with state writes, including writes to another class', () => {
    expect(block(state, 'CartComponent', '(click) template L4')).toBe([
      '(click) template L4',
      '  clear L35',
      '    L37 CartStore.items set []  after: if (!this.open) return',
      '      → runs count (computed) L9',
      '    L38 page set 1  after: if (!this.open) return',
      '      → runs effect L17',
      '      → runs effect L20',
    ].join('\n'));
  });

  it('puts user events first and filters by trigger or method', () => {
    const order = of(forms, 'OrderComponent').triggers.map((t) => t.trigger);
    expect(order.slice(0, 2)).toEqual(['(blur) template L4', '(ngSubmit) template L4']);
    expect(findTriggers(of(forms, 'OrderComponent'), 'recalc').map((t) => t.trigger)).toEqual(['(blur) template L4', 'form.address.city.valueChanges']);
    expect(findTriggers(of(forms, 'OrderComponent'), 'ngOnChanges').map((t) => t.trigger)).toEqual(['ngOnChanges']);
  });
});

describe('hotspots and summaries', () => {
  it('ranks what the most triggers change', () => {
    expect(of(forms, 'OrderComponent').targets[0]).toEqual({ name: 'form.total', triggers: 3, sites: 2 });
    expect(of(state, 'CartComponent').targets.map((t) => t.name)).toEqual(['loading', 'page']);
  });

  it('writes a triggers document and summary tables', () => {
    const { files } = renderOutputs(forms.result);
    expect(files.get('files/src/app/order.component.ts.md')).toContain('files/src/app/order.component.ts.triggers.md');
    expect(files.get('files/src/app/order.component.ts.triggers.md')).toContain('### Hotspots');
    expect(files.get('files/src/app/order.component.ts.forms.md')).toContain('| form.total | 2 | 3 |  |  |');
    expect(renderOutputs(state.result).files.get('files/src/app/cart.component.ts.state.md')).toContain('| page | signal | 3 | 3 |');
  });
});
