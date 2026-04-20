import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { SupabaseService } from '../../core/supabase.service';
import { LucideAngularModule, MessageSquare, Phone } from 'lucide-angular';

@Component({
  selector: 'app-conversations',
  standalone: true,
  imports: [CommonModule, LucideAngularModule],
  templateUrl: './conversations.component.html',
})
export class ConversationsComponent implements OnInit {
  sessions: any[] = [];
  selectedSessionId: string | null = null;
  messages: any[] = [];
  readonly MessageSquare = MessageSquare;
  readonly Phone = Phone;

  constructor(private supabase: SupabaseService) {}

  async ngOnInit() {
    this.fetchSessions();
  }

  async fetchSessions() {
    // Group conversations by session_id to get a list of sessions
    // For simplicity, we fetch the latest 50 messages and group them in memory or use a distinct query
    const { data } = await this.supabase.supabase
      .from('conversations')
      .select('session_id, channel, created_at, message')
      .order('created_at', { ascending: false });
    
    // Simple grouping logic
    const uniqueSessions = new Map();
    data?.forEach(msg => {
      if (!uniqueSessions.has(msg.session_id)) {
        uniqueSessions.set(msg.session_id, {
          id: msg.session_id,
          channel: msg.channel,
          last_message: msg.message,
          timestamp: msg.created_at
        });
      }
    });
    this.sessions = Array.from(uniqueSessions.values());
  }

  async selectSession(sessionId: string) {
    this.selectedSessionId = sessionId;
    const { data } = await this.supabase.supabase
      .from('conversations')
      .select('*')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: true });
    this.messages = data || [];
  }
}
