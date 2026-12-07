import { Component, OnInit, input } from '@angular/core';
import { FormGroup, ReactiveFormsModule } from '@angular/forms';

@Component({
  selector: 'app-address-fields',
  imports: [ReactiveFormsModule],
  template: `
    <div [formGroup]="group()">
      <input formControlName="street" />
      <input formControlName="zip" />
      <button (click)="clearZip()">Clear</button>
    </div>
  `,
})
export class AddressFieldsComponent implements OnInit {
  group = input.required<FormGroup>();

  ngOnInit() {
    this.group().get('street')!.valueChanges.subscribe(() => this.group().get('zip')!.markAsDirty());
  }

  clearZip() {
    this.group().get('zip')!.reset();
  }
}
