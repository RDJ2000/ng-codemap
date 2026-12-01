import { Injectable, Signal, computed } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { BaseApi } from '../../core/base-api.service';
import { Project } from '../../core/models';

@Injectable({ providedIn: 'root' })
export class ProjectsService extends BaseApi {
  readonly projects = toSignal(this.list(), { initialValue: [] as Project[] });
  readonly count = computed(() => this.projects().length);

  list() {
    return this.http.get<Project[]>(this.url('/projects'));
  }

  create(name: string) {
    return this.http.post<Project>(this.url('/projects'), { name });
  }

  byId(id: Signal<number>) {
    return computed(() => this.projects().find((p) => p.id === id()));
  }
}
