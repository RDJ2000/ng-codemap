import { Component, inject } from '@angular/core';
import { FormArray, FormBuilder, FormControl, Validators } from '@angular/forms';
import { ProfileService } from './profile.service';

@Component({ selector: 'app-signup', templateUrl: './signup.component.html' })
export class SignupComponent {
  private fb = inject(FormBuilder);
  private api = inject(ProfileService);
  form = this.fb.group({
    person: this.fb.group({ name: ['', { validators: Validators.required }] }),
    pets: this.fb.array<ReturnType<SignupComponent['pet']>>([]),
    note: new FormControl('', { nonNullable: true }),
  });

  get pets(): FormArray {
    return this.form.controls.pets;
  }

  pet() {
    return this.fb.group({ name: [''] });
  }

  addPet() {
    this.pets.push(this.pet());
  }

  next() {
    const group = this.current();
    group.markAllAsTouched();
    this.current().disable();
    for (const control of this.pets.controls) control.enable();
    for (const other of this.others()) other.setValue('');
  }

  send() {
    this.api.load().subscribe({
      next: () => this.form.reset(),
      error: () => this.form.controls.note.reset(),
    });
  }

  private current() {
    return [this.form.controls.person, this.form][0];
  }

  private others() {
    return [this.form.controls.note];
  }
}
