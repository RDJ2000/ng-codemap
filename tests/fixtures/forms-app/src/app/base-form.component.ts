import { FormGroup } from '@angular/forms';

export abstract class BaseFormComponent {
  form!: FormGroup;

  lockAll() {
    this.form.disable();
  }
}
