import { Routes } from '@angular/router';
import { ShellComponent } from './core/shell/shell.component';

export const routes: Routes = [
  {
    path: '',
    component: ShellComponent,
    children: [
      { path: '', redirectTo: 'bookings', pathMatch: 'full' },
      { 
        path: 'bookings', 
        loadComponent: () => import('./features/bookings/bookings.component').then(m => m.BookingsComponent) 
      },
      { 
        path: 'conversations', 
        loadComponent: () => import('./features/conversations/conversations.component').then(m => m.ConversationsComponent) 
      },
      { 
        path: 'settings', 
        loadComponent: () => import('./features/settings/settings.component').then(m => m.SettingsComponent) 
      },
      { 
        path: 'embed', 
        loadComponent: () => import('./features/embed/embed.component').then(m => m.EmbedComponent) 
      },
    ]
  }
];
