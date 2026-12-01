import { inject } from '@angular/core';
import { ResolveFn } from '@angular/router';
import { Project } from '../../core/models';
import { ProjectsService } from './projects.service';

export const projectResolver: ResolveFn<Project | undefined> = (route) => {
  const id = Number(route.paramMap.get('id'));
  return inject(ProjectsService)
    .projects()
    .find((p) => p.id === id);
};
