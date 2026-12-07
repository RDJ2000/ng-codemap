import { Component, OnInit } from '@angular/core';
import { FormControl, FormGroup } from '@angular/forms';

@Component({ selector: 'app-loop', template: '' })
export class LoopComponent implements OnInit {
  form = new FormGroup({ a: new FormControl(0), b: new FormControl(0) });

  ngOnInit() {
    this.form.controls.a.valueChanges.subscribe((v) => this.form.controls.b.setValue(v));
    this.form.controls.b.valueChanges.subscribe(this.onB);
  }

  onB = (v: number | null) => {
    this.form.controls.a.setValue(v);
  };
}
