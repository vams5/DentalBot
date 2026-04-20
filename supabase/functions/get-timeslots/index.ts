import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7"

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const body = await req.json().catch(() => ({}))

    // Support both GET (query params) and POST (JSON body) from VAPI
    const url = new URL(req.url)
    const appointment_type: string = body.appointment_type || url.searchParams.get('appointment_type') || ''
    const provider_name: string   = body.provider_name   || url.searchParams.get('provider_name')   || 'any'
    const date: string            = body.date            || url.searchParams.get('date')            || ''
    const businessId: string      = body.businessId      || url.searchParams.get('businessId')      || ''

    if (!date) {
      return new Response(JSON.stringify({ error: 'date is required (YYYY-MM-DD)' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      })
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    // Build the date range for the requested day
    const startOfDay = new Date(`${date}T00:00:00.000Z`)
    const endOfDay   = new Date(`${date}T23:59:59.999Z`)

    // Fetch ALL slots for the day (booked and unbooked) so VAPI can see accurate availability
    let query = supabase
      .from('available_slots')
      .select('id, slot_datetime, is_booked')
      .gte('slot_datetime', startOfDay.toISOString())
      .lte('slot_datetime', endOfDay.toISOString())
      .order('slot_datetime', { ascending: true })

    // Optionally filter by business
    if (businessId) {
      query = query.eq('business_id', businessId)
    }

    const { data: slots, error } = await query

    if (error) throw error

    if (!slots || slots.length === 0) {
      // No slots exist at all for this day — fully booked or not generated
      return new Response(JSON.stringify({
        available_slots: [],
        message: `No slots found for ${date}. The clinic may be closed or fully booked.`
      }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      })
    }

    // Map to a clean response with explicit "available" field
    const timeslots = slots.map((slot) => {
      const dt = new Date(slot.slot_datetime)
      return {
        slot_id:   slot.id,
        datetime:  slot.slot_datetime,
        time:      dt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'America/Chicago' }),
        date:      dt.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'America/Chicago' }),
        available: slot.is_booked === false,   // ← THIS is the key field VAPI checks
      }
    })

    return new Response(JSON.stringify({
      date,
      appointment_type: appointment_type || 'not specified',
      provider:         provider_name,
      available_slots:  timeslots,
    }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })

  } catch (error) {
    console.error('get-timeslots error:', error)
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })
  }
})
