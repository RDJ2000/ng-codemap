import { Component, HostListener, Input, OnInit, effect, inject, signal } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, Validators } from '@angular/forms';
import { combineLatest } from 'rxjs';
import { debounceTime, tap } from 'rxjs/operators';
import { BaseFormComponent } from './base-form.component';
import { ProfileService } from './profile.service';

@Component({ selector: 'app-profile', templateUrl: './profile.component.html' })
export class ProfileComponent extends BaseFormComponent implements OnInit {
  private fb = inject(FormBuilder);
  private api = inject(ProfileService);
  mode = signal('view');
  rows: string[] = [];

  constructor() {
    super();
    effect(() => {
      if (this.mode() === 'view') this.lockAll();
    });
  }

  get emails(): FormArray {
    return this.form.get('emails') as FormArray;
  }

  @Input() set readonly(value: boolean) {
    if (value) {
      this.form.controls['name'].disable();
    } else {
      this.form.controls['name'].enable();
    }
  }

  ngOnInit() {
    this.form = this.fb.group({
      name: ['', Validators.required],
      kind: new FormControl('a'),
      emails: this.fb.array([this.emailRow()]),
      address: this.buildAddress(),
    });
    this.watch();
    this.api.load().subscribe((data) => this.form.patchValue(data));
    setTimeout(() => this.form.markAllAsTouched());
    this.rows.push('not a form');
  }

  private buildAddress(): FormGroup {
    return this.fb.group({ street: [''], zip: [''] });
  }

  private emailRow() {
    return this.fb.group({ address: [''], primary: [false] });
  }

  private watch() {
    combineLatest([this.form.get('name')!.valueChanges, this.form.get(['address', 'zip'])!.valueChanges])
      .pipe(debounceTime(100), tap(() => this.refresh()))
      .subscribe();
    this.form.controls['kind'].valueChanges.subscribe((kind) => {
      switch (kind) {
        case 'b':
          this.form.get('address.street')!.setValue('');
          break;
      }
    });
  }

  refresh() {
    const { address } = this.form.controls;
    address.patchValue({ street: 'x' });
  }

  addEmail() {
    this.emails.push(this.emailRow());
  }

  clearPrimary() {
    this.emails.controls.forEach((row) => row.get('primary')!.setValue(false));
  }

  setField(field: string) {
    this.form.get(field)?.markAsDirty();
  }

  touch(control: FormControl) {
    control.markAsTouched();
  }

  @HostListener('window:beforeunload')
  onLeave() {
    this.form.reset();
  }
}
