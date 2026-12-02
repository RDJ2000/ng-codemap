import { Injectable } from '@angular/core';
import { of } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class Api {
  update() {
    return of([] as string[]);
  }
}

@Injectable({ providedIn: 'root' })
export class Toasts {
  success(message: string) {
    console.log(message);
  }
}
