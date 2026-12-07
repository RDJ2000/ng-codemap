import { Component, inject } from '@angular/core';
import { FormBuilder, FormGroup } from '@angular/forms';

@Component({ selector: 'app-wizard', templateUrl: './wizard.component.html' })
export class WizardComponent {
  private fb = inject(FormBuilder);
  step = 0;
  data?: { name: string };
  form = this.fb.group({
    one: this.fb.group({ name: [''] }),
    two: this.fb.group({ city: [''] }),
    agree: [false],
  });

  fill() {
    if (!this.data) return;
    if (this.step > 0) {
      throw new Error('late');
    }
    this.form.controls.agree.setValue(true);
  }

  next() {
    this.currentGroup().markAllAsTouched();
    const chosen = this.step ? this.form.controls.one : this.form.controls.two;
    chosen.disable();
    this.only().enable();
  }

  wipe(target: FormGroup) {
    target.reset();
  }

  private currentGroup() {
    const { one, two } = this.form.controls;
    return [one, two][this.step];
  }

  private only() {
    return this.form.controls.agree;
  }
}
