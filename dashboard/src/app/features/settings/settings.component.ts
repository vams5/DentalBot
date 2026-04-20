import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { SupabaseService } from '../../core/supabase.service';
import { LucideAngularModule, Save, Plus, Trash2, Copy, Check } from 'lucide-angular';

@Component({
  selector: 'app-settings',
  standalone: true,
  imports: [CommonModule, FormsModule, LucideAngularModule],
  templateUrl: './settings.component.html',
})
export class SettingsComponent implements OnInit {
  activeTab = 'info';
  business: any = {};
  newService = { name: '', description: '', price_min: 0, price_max: 0, duration_minutes: 60 };
  newInsurance = '';
  voiceOptions = ['Savannah'];
  
  readonly Save = Save;
  readonly Plus = Plus;
  readonly Trash2 = Trash2;
  readonly Copy = Copy;
  readonly Check = Check;

  constructor(private supabase: SupabaseService) {}

  async ngOnInit() {
    this.fetchBusiness();
  }

  async fetchBusiness() {
    const { data } = await this.supabase.supabase
      .from('businesses')
      .select('*')
      .limit(1)
      .single();
    this.business = data || {};
    if (!this.business.vapi_voice) {
      this.business.vapi_voice = 'Savannah';
    }
  }

  async saveBusiness() {
    await this.supabase.supabase
      .from('businesses')
      .update(this.business)
      .eq('id', this.business.id);
    alert('Settings saved!');
  }

  addService() {
    if (!this.business.services) this.business.services = [];
    this.business.services.push({ ...this.newService, id: Math.random().toString(36).substr(2, 9) });
    this.newService = { name: '', description: '', price_min: 0, price_max: 0, duration_minutes: 60 };
  }

  removeService(id: string) {
    this.business.services = this.business.services.filter((s: any) => s.id !== id);
  }

  addInsurance() {
    if (this.newInsurance && !this.business.accepted_insurance.includes(this.newInsurance)) {
      this.business.accepted_insurance.push(this.newInsurance);
      this.newInsurance = '';
    }
  }

  removeInsurance(name: string) {
    this.business.accepted_insurance = this.business.accepted_insurance.filter((i: string) => i !== name);
  }

  async activateVoice() {
    // Persist latest settings (including selected voice) before activation.
    await this.supabase.supabase
      .from('businesses')
      .update({ vapi_voice: this.business.vapi_voice || 'Savannah' })
      .eq('id', this.business.id);

    // Call setup-voice edge function
    const { data, error } = await this.supabase.supabase.functions.invoke('setup-voice', {
      body: { businessId: this.business.id }
    });
    if (!error) {
      alert('Voice Agent Activated!');
      this.fetchBusiness();
    }
  }
}
