import { Injectable } from '@angular/core';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { environment } from '../../environments/environment';

@Injectable({
  providedIn: 'root'
})
export class SupabaseService {
  public supabase: SupabaseClient;

  constructor() {
    this.supabase = createClient(environment.supabaseUrl, environment.supabaseKey);
  }

  get auth() {
    return this.supabase.auth;
  }

  get currentUser() {
    return this.supabase.auth.getUser();
  }

  // Helper for realtime
  onTableChange(table: string, callback: (payload: any) => void) {
    return this.supabase
      .channel('public:' + table)
      .on('postgres_changes', { event: '*', schema: 'public', table: table }, callback)
      .subscribe();
  }
}
