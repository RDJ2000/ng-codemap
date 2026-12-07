import { Component, EventEmitter, Input, OnInit, Output, computed, signal } from '@angular/core';
import { FormBuilder, FormGroup } from '@angular/forms';

@Component({
  selector: 'app-item-list',
  templateUrl: './item-list.component.html',
})
export class ItemListComponent implements OnInit {
  @Input() items: string[] = [];
  @Output() picked = new EventEmitter<string>();
  count = signal(0);
  double = computed(() => this.count() * 2);
  form!: FormGroup;

  constructor(private fb: FormBuilder) {}

  ngOnInit() {
    this.form = this.fb.group({ query: [''] });
  }

  pick(item: string) {
    this.picked.emit(item);
    this.count.set(this.count() + 1);
  }
}
