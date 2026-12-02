import { Injectable } from '@angular/core';
import { CrudService } from './crud.service';

@Injectable({ providedIn: 'root' })
export class PatientsService extends CrudService {
  protected readonly resource = 'patients';
}
