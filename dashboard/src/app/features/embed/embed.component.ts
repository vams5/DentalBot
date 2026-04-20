import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { SupabaseService } from '../../core/supabase.service';
import { LucideAngularModule, Copy, Check, Info } from 'lucide-angular';

@Component({
  selector: 'app-embed',
  standalone: true,
  imports: [CommonModule, LucideAngularModule],
  templateUrl: './embed.component.html',
})
export class EmbedComponent implements OnInit {
  business: any = {};
  copied = false;
  readonly Copy = Copy;
  readonly Check = Check;
  readonly Info = Info;

  constructor(private supabase: SupabaseService) {}

  async ngOnInit() {
    const { data } = await this.supabase.supabase
      .from('businesses')
      .select('*')
      .limit(1)
      .single();
    this.business = data || {};
  }

  get snippet() {
    const voiceAttr = this.business.vapi_assistant_id ? `\n  data-vapi-assistant-id="${this.business.vapi_assistant_id}"` : '';
    const vapiPublicKey = '7e4e383b-4c0b-4eb0-8e82-b4094f1c7839';
    
    return `<script 
  src="https://your-cdn.com/dental-widget.js" 
  data-business-id="${this.business.id}"${voiceAttr}
  data-vapi-public-key="${vapiPublicKey}"
></script>`;
  }

  copyToClipboard() {
    navigator.clipboard.writeText(this.snippet);
    this.copied = true;
    setTimeout(() => this.copied = false, 2000);
  }
}
