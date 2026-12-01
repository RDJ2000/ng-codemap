import { NgFor, NgIf } from '@angular/common';
import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { NotificationService } from '../../core/notification.service';
import { Project } from '../../core/models';
import { ProjectsService } from './projects.service';

@Component({
  selector: 'app-project-list',
  imports: [NgFor, NgIf, RouterLink, FormsModule],
  templateUrl: './project-list.component.html',
})
export class ProjectListComponent {
  private service = inject(ProjectsService);
  private notify = inject(NotificationService);

  projects = this.service.projects;
  newName = '';
  creating = false;

  trackById(_index: number, project: Project): number {
    return project.id;
  }

  create() {
    const name = this.newName.trim();
    if (!name) {
      return;
    }
    this.creating = true;
    this.service.create(name).subscribe({
      next: () => {
        this.notify.push(`Project "${name}" created`);
        this.newName = '';
        this.creating = false;
      },
      error: () => {
        this.creating = false;
      },
    });
  }
}
