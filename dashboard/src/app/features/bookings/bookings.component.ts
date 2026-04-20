import { Component, OnDestroy, OnInit, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { SupabaseService } from '../../core/supabase.service';
import { LucideAngularModule, CheckCircle, RefreshCw, XCircle } from 'lucide-angular';
import { environment } from '../../../environments/environment';

type BookingStatus = 'pending' | 'confirmed' | 'cancelled' | 'completed';

interface Booking {
  id: string;
  patient_name: string;
  patient_phone: string;
  service_name: string;
  slot_display: string;
  status: BookingStatus;
  channel: 'chat' | 'voice';
}

interface BusinessService {
  id?: string;
  name: string;
}

interface SlotOption {
  slot_datetime: string;
  slot_display: string;
}

interface DashboardBusiness {
  id: string;
  name: string;
  slug: string;
  services: BusinessService[];
}

interface BookingsResponse {
  bookings: Booking[];
  business: DashboardBusiness;
  availableSlots: SlotOption[];
}

@Component({
  selector: 'app-bookings',
  standalone: true,
  imports: [CommonModule, FormsModule, LucideAngularModule],
  templateUrl: './bookings.component.html',
})
export class BookingsComponent implements OnInit, OnDestroy {
  bookings: Booking[] = [];
  business: DashboardBusiness | null = null;
  availableSlots: SlotOption[] = [];
  error = '';
  isLoading = false;
  isCreating = false;
  createError = '';
  createSuccess = '';
  manualBooking = {
    patientName: '',
    patientPhone: '',
    serviceName: '',
    slotDatetime: '',
  };
  readonly CheckCircle = CheckCircle;
  readonly RefreshCw = RefreshCw;
  readonly XCircle = XCircle;
  private realtimeSubscription: any | null = null;
  private syncChannel = new BroadcastChannel('dental_booking_sync');

  constructor(
    private supabase: SupabaseService,
    private cdr: ChangeDetectorRef
  ) {}

  async ngOnInit() {
    await this.fetchBookings();
    
    // Subscribe to real-time updates on the bookings table (Server-side)
    this.realtimeSubscription = this.supabase.onTableChange('bookings', (payload) => {
      console.log('Real-time booking change detected:', payload);
      void this.fetchBookings({ silent: true });
    });

    // Also listen for local custom events (If widget is on same page)
    window.addEventListener('booking-confirmed', () => {
      console.log('Local booking-confirmed event detected');
      void this.fetchBookings({ silent: true });
    });

    // Listen to BroadcastChannel (If widget is in another tab on same origin)
    this.syncChannel.onmessage = (event) => {
      if (event.data.type === 'REFRESH_BOOKINGS') {
        console.log('Sync channel refresh requested');
        void this.fetchBookings({ silent: true });
      }
    };
  }

  ngOnDestroy() {
    if (this.realtimeSubscription) {
      this.realtimeSubscription.unsubscribe();
    }
    this.syncChannel.close();
  }

  async fetchBookings(options: { silent?: boolean } = {}) {
    if (!options.silent) {
      this.isLoading = true;
    }

    this.error = '';

    const { data, error } = await this.supabase.supabase.functions.invoke<BookingsResponse>('dashboard-bookings', {
      body: {
        action: 'list',
        businessSlug: environment.businessSlug,
      },
    });

    this.isLoading = false;

    if (error) {
      this.bookings = [];
      this.business = null;
      this.availableSlots = [];
      this.error = 'Unable to load appointments right now. Please try again.';
      return;
    }

    this.bookings = data?.bookings ?? [];
    this.business = data?.business ?? null;
    this.availableSlots = data?.availableSlots ?? [];

    if (this.business && !this.manualBooking.serviceName && this.business.services.length > 0) {
      this.manualBooking.serviceName = this.business.services[0].name;
    }

    if (!this.manualBooking.slotDatetime) {
      this.manualBooking.slotDatetime = this.availableSlots[0]?.slot_datetime ?? '';
    } else if (!this.availableSlots.some((slot) => slot.slot_datetime === this.manualBooking.slotDatetime)) {
      this.manualBooking.slotDatetime = this.availableSlots[0]?.slot_datetime ?? '';
    }

    // Force Angular to update the view since we might be calling this from outside NgZone
    // (e.g. from Supabase Realtime or BroadcastChannel)
    this.cdr.detectChanges();
  }

  async updateStatus(id: string, status: BookingStatus) {
    const { error } = await this.supabase.supabase.functions.invoke('dashboard-bookings', {
      body: {
        action: 'update-status',
        bookingId: id,
        status,
        businessSlug: environment.businessSlug,
      },
    });

    if (error) {
      this.error = 'Unable to update this appointment right now. Please try again.';
      return;
    }

    await this.fetchBookings({ silent: true });
  }

  async createBooking() {
    this.createError = '';
    this.createSuccess = '';

    if (!this.manualBooking.patientName || !this.manualBooking.patientPhone || !this.manualBooking.serviceName || !this.manualBooking.slotDatetime) {
      this.createError = 'Please fill out the patient, phone, service, and time fields.';
      return;
    }

    this.isCreating = true;

    const { error } = await this.supabase.supabase.functions.invoke('dashboard-bookings', {
      body: {
        action: 'create-booking',
        businessSlug: environment.businessSlug,
        patientName: this.manualBooking.patientName,
        patientPhone: this.manualBooking.patientPhone,
        serviceName: this.manualBooking.serviceName,
        slotDatetime: this.manualBooking.slotDatetime,
      },
    });

    this.isCreating = false;

    if (error) {
      this.createError = 'Unable to create this booking right now. Please choose another slot or try again.';
      return;
    }

    this.manualBooking = {
      patientName: '',
      patientPhone: '',
      serviceName: this.business?.services[0]?.name ?? '',
      slotDatetime: '',
    };
    this.createSuccess = 'Appointment created successfully.';
    await this.fetchBookings({ silent: true });
  }
}
