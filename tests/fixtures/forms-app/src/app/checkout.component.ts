import { Component, OnInit, inject } from '@angular/core';
import { FormBuilder } from '@angular/forms';
import { AddressFieldsComponent } from './address-fields.component';
import { FormRules } from './form-rules.service';
import { resetAll } from './form-utils';
import { PetRowComponent } from './pet-row.component';

@Component({
  selector: 'app-checkout',
  imports: [AddressFieldsComponent, PetRowComponent],
  templateUrl: './checkout.component.html',
})
export class CheckoutComponent implements OnInit {
  private fb = inject(FormBuilder);
  private rules = inject(FormRules);
  form = this.fb.group({
    name: [''],
    address: this.fb.group({ street: [''], zip: [''] }),
    pets: this.fb.array([this.fb.group({ name: [''] })]),
  });

  ngOnInit() {
    this.rules.lockAddress(this.form);
    this.rules.watch(this.form);
  }

  save() {
    resetAll(this.form);
  }
}
