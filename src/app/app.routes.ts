import { Routes } from '@angular/router';

export const routes: Routes = [
  // Page principale : son contenu (rangées de repos, twins, quiz) reste rendu par App.
  { path: '', pathMatch: 'full', title: 'Reporeco', children: [] },
  { path: 'monitoring', title: 'Monitoring · Reporeco', loadComponent: () => import('./monitoring').then(m => m.Monitoring) },
  { path: 'topics', title: 'Topics · Reporeco', loadComponent: () => import('./topics').then(m => m.Topics) },
  { path: 'dashboard', title: 'Dashboard · Reporeco', loadComponent: () => import('./dashboard').then(m => m.Dashboard) },
  { path: 'visualize', title: 'Visualize · Reporeco', loadComponent: () => import('./visualize').then(m => m.Visualize) },
  { path: '**', redirectTo: '' },
];
