import { Component } from '@angular/core';
import { RouterOutlet, RouterModule } from '@angular/router';
import { CommonModule } from '@angular/common';
import { LucideAngularModule, Calendar, MessageSquare, Settings, Code, LogOut } from 'lucide-angular';

@Component({
  selector: 'app-shell',
  standalone: true,
  imports: [CommonModule, RouterOutlet, RouterModule, LucideAngularModule],
  templateUrl: './shell.component.html',
})
export class ShellComponent {
  readonly Calendar = Calendar;
  readonly MessageSquare = MessageSquare;
  readonly Settings = Settings;
  readonly Code = Code;
  readonly LogOut = LogOut;

  navItems = [
    { label: 'Bookings', route: '/bookings', icon: 'calendar' },
    { label: 'Conversations', route: '/conversations', icon: 'message-square' },
    { label: 'Settings', route: '/settings', icon: 'settings' },
    { label: 'Embed Code', route: '/embed', icon: 'code' },
  ];
}
