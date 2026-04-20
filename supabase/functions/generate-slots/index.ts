import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7"

serve(async (req) => {
  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    // 1. Fetch all businesses
    const { data: businesses, error: bizError } = await supabase
      .from('businesses')
      .select('id, working_hours')

    if (bizError) throw bizError

    const allSlots = []
    const now = new Date()
    
    // 2. Loop over businesses and generate slots for next 7 days
    for (const business of businesses) {
      for (let i = 0; i < 7; i++) {
        const date = new Date(now)
        date.setDate(date.getDate() + i)
        const dayName = date.toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase()
        const hours = business.working_hours[dayName]

        if (!hours || hours.closed) continue

        const [openHour, openMin] = hours.open.split(':').map(Number)
        const [closeHour, closeMin] = hours.close.split(':').map(Number)

        let current = new Date(date)
        current.setHours(openHour, openMin, 0, 0)
        const end = new Date(date)
        end.setHours(closeHour, closeMin, 0, 0)

        while (current < end) {
          allSlots.push({
            business_id: business.id,
            slot_datetime: current.toISOString(),
            is_booked: false
          })
          current.setMinutes(current.getMinutes() + 30) // 30-minute intervals
        }
      }
    }

    // 3. Upsert into available_slots
    if (allSlots.length > 0) {
      const { error: upsertError } = await supabase
        .from('available_slots')
        .upsert(allSlots, { onConflict: 'business_id, slot_datetime' })
      
      if (upsertError) throw upsertError
    }

    return new Response(JSON.stringify({ status: 'success', slots_generated: allSlots.length }), { status: 200, headers: { 'Content-Type': 'application/json' } })

  } catch (error) {
    console.error(error)
    return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
})
