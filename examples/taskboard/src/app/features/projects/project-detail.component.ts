import { Component, computed, inject, input, numberAttribute } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TaskBoardComponent } from '../tasks/task-board.component';
import { ProjectsService } from './projects.service';

@Component({
  selector: 'app-project-detail',
  imports: [TaskBoardComponent, RouterLink],
  template: `
    @if (project(); as p) {
      <h1>{{ p.name }}</h1>
      <app-task-board [projectId]="p.id" />
    } @else {
      <p>Project not found.</p>
    }
    <a routerLink="/projects">All projects</a>
  `,
})
export class ProjectDetailComponent {
  private service = inject(ProjectsService);

  /** Bound from the :id route parameter (withComponentInputBinding). */
  id = input.required<number, unknown>({ transform: numberAttribute });
  project = computed(() => this.service.projects().find((p) => p.id === this.id()));
}
