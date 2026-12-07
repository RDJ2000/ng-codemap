import { Injectable } from '@angular/core';
import { FormGroup, Validators } from '@angular/forms';

@Injectable({ providedIn: 'root' })
export class FormRules {
  lockAddress(form: FormGroup) {
    form.get('address')!.disable();
    this.requireZip(form);
  }

  watch(form: FormGroup) {
    form.get('name')!.valueChanges.subscribe(() => form.get('address')!.enable());
  }

  private requireZip(group: FormGroup) {
    group.get('address.zip')!.setValidators(Validators.required);
  }
}
