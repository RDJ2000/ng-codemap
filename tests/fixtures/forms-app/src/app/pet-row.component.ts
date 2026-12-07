import { Component, Input } from '@angular/core';
import { FormGroup, ReactiveFormsModule } from '@angular/forms';

@Component({
  selector: 'app-pet-row',
  imports: [ReactiveFormsModule],
  template: `
    <div [formGroup]="row">
      <input formControlName="name" />
      <button (click)="row.reset()">Clear</button>
    </div>
  `,
})
export class PetRowComponent {
  @Input() row!: FormGroup;
}
