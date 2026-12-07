import { Component, inject, OnInit, OnChanges } from '@angular/core';
import { FormBuilder, Validators } from '@angular/forms';

@Component({ selector: 'app-order', template: '<form [formGroup]="form" (ngSubmit)="save()"><input formControlName="qty" (blur)="recalc()"></form>' })
export class OrderComponent implements OnInit, OnChanges {
  private fb = inject(FormBuilder);
  form = this.fb.group({ qty: [0], total: [0], address: this.fb.group({ city: [''] }) });

  ngOnInit() {
    this.watchQty();
    this.form.get('address.city')!.valueChanges.subscribe(() => this.recalc());
  }
  ngOnChanges() { this.form.patchValue({ qty: 1 }); }
  private watchQty() {
    this.form.controls.qty.valueChanges.subscribe(q => this.form.controls.total.setValue((q ?? 0) * 2, { emitEvent: false }));
  }
  recalc() {
    const total = this.form.get('total');
    total?.disable();
    this.form.get('qty')?.setValidators(Validators.required);
  }
  save() { this.form.reset(); }
}
