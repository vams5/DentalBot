import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7"

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')
const TWILIO_ACCOUNT_SID = Deno.env.get('TWILIO_ACCOUNT_SID')
const TWILIO_AUTH_TOKEN = Deno.env.get('TWILIO_AUTH_TOKEN')
const TWILIO_FROM_NUMBER = Deno.env.get('TWILIO_FROM_NUMBER')

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

type NotifyPayload = {
  bookingId?: string
  eventType?: 'new-booking' | 'appointment-confirmed'
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const payload = (await req.json().catch(() => ({}))) as NotifyPayload
    const bookingId = payload.bookingId

    if (!bookingId) {
      throw new Error('bookingId is required')
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    // 1. Fetch booking and business details
    const { data: booking, error: bookError } = await supabase
      .from('bookings')
      .select('id, patient_name, patient_phone, patient_email, service_name, slot_display, status, channel, businesses(id, name, email, phone)')
      .eq('id', bookingId)
      .single()

    if (bookError || !booking) throw new Error('Booking not found')

    const business = booking.businesses
    if (!business) throw new Error('Business not found for booking')

    const eventType = payload.eventType ?? (booking.status === 'confirmed' ? 'appointment-confirmed' : 'new-booking')
    const channelEmoji = booking.channel === 'chat' ? '💬 Chat' : '📞 Voice'

    const tasks: Array<Promise<unknown>> = []

    if (eventType === 'appointment-confirmed') {
      tasks.push(sendAdminConfirmationEmail(business.email, booking, channelEmoji))

      if (booking.patient_email) {
        tasks.push(sendPatientConfirmationEmail(booking.patient_email, business.name, booking))
      }

      if (booking.patient_phone) {
        tasks.push(sendTwilioSms(
          booking.patient_phone,
          `✅ ${business.name}: Your appointment is confirmed for ${booking.slot_display} (${booking.service_name}). Reply or call ${business.phone} if you need changes.`
        ))
      }

      if (business.phone) {
        tasks.push(sendTwilioSms(
          business.phone,
          `📅 Confirmed: ${booking.patient_name} (${booking.patient_phone}) for ${booking.service_name} on ${booking.slot_display}.`
        ))
      }
    } else {
      tasks.push(sendAdminNewBookingEmail(business.email, booking, channelEmoji))
    }

    const results = await Promise.allSettled(tasks)
    const failed = results
      .map((result, index) => ({ result, index }))
      .filter(({ result }) => result.status === 'rejected')
      .map(({ result, index }) => ({
        task: index,
        reason: result.status === 'rejected' ? String(result.reason) : '',
      }))

    return new Response(JSON.stringify({ success: true, eventType, failed }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })

  } catch (error) {
    console.error(error)
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})

async function sendAdminNewBookingEmail(adminEmail: string, booking: any, channelEmoji: string) {
  return sendResendEmail({
    to: [adminEmail],
    subject: `New Booking: ${booking.patient_name} - ${booking.slot_display}`,
    html: `
      <h1>New Appointment Booked</h1>
      <p>A patient has booked a new appointment via ${channelEmoji}.</p>
      <hr />
      <p><strong>Patient Name:</strong> ${booking.patient_name}</p>
      <p><strong>Phone:</strong> ${booking.patient_phone}</p>
      <p><strong>Service:</strong> ${booking.service_name}</p>
      <p><strong>Date & Time:</strong> ${booking.slot_display}</p>
      <p><strong>Channel:</strong> ${channelEmoji}</p>
      <hr />
      <p><a href="https://dental-dashboard.vercel.app/bookings">View in Dashboard</a></p>
    `,
  })
}

async function sendAdminConfirmationEmail(adminEmail: string, booking: any, channelEmoji: string) {
  return sendResendEmail({
    to: [adminEmail],
    subject: `Appointment Confirmed: ${booking.patient_name} - ${booking.slot_display}`,
    html: `
      <h1>Appointment Confirmed</h1>
      <p>The appointment has been marked as <strong>confirmed</strong>.</p>
      <hr />
      <p><strong>Patient Name:</strong> ${booking.patient_name}</p>
      <p><strong>Phone:</strong> ${booking.patient_phone}</p>
      <p><strong>Service:</strong> ${booking.service_name}</p>
      <p><strong>Date & Time:</strong> ${booking.slot_display}</p>
      <p><strong>Channel:</strong> ${channelEmoji}</p>
      <hr />
      <p><a href="https://dental-dashboard.vercel.app/bookings">Open Dashboard</a></p>
    `,
  })
}

async function sendPatientConfirmationEmail(patientEmail: string, businessName: string, booking: any) {
  return sendResendEmail({
    to: [patientEmail],
    subject: `${businessName}: Appointment Confirmed`,
    html: `
      <h1>Your Appointment is Confirmed ✅</h1>
      <p>Hi ${booking.patient_name},</p>
      <p>Your appointment with <strong>${businessName}</strong> is confirmed.</p>
      <hr />
      <p><strong>Service:</strong> ${booking.service_name}</p>
      <p><strong>Date & Time:</strong> ${booking.slot_display}</p>
      <hr />
      <p>If you need to reschedule, please call the clinic.</p>
    `,
  })
}

async function sendResendEmail(input: { to: string[]; subject: string; html: string }) {
  if (!RESEND_API_KEY || input.to.length === 0) return

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${RESEND_API_KEY}`,
    },
    body: JSON.stringify({
      from: 'Dental AI <onboarding@resend.dev>',
      to: input.to,
      subject: input.subject,
      html: input.html,
    }),
  })

  if (!res.ok) {
    const errorText = await res.text()
    throw new Error(`Resend failed: ${errorText}`)
  }
}

async function sendTwilioSms(to: string, body: string) {
  if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_FROM_NUMBER || !to) return

  const credentials = btoa(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`)
  const payload = new URLSearchParams({
    To: to,
    From: TWILIO_FROM_NUMBER,
    Body: body,
  })

  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Messages.json`, {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: payload,
  })

  if (!res.ok) {
    const errorText = await res.text()
    throw new Error(`Twilio SMS failed: ${errorText}`)
  }
}
