import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7"
import Anthropic from "https://esm.sh/@anthropic-ai/sdk@0.18.0"

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const { businessId, sessionId, message } = await req.json()

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    const openaiKey = Deno.env.get('OPENAI_API_KEY')
    const anthropicKey = Deno.env.get('ANTHROPIC_API_KEY')

    // 1. Fetch business info
    const { data: business, error: bizError } = await supabase
      .from('businesses')
      .select('*')
      .eq('id', businessId)
      .single()

    if (bizError || !business) throw new Error('Business not found')

    // 2. Fetch history (last 10 messages)
    const { data: history } = await supabase
      .from('conversations')
      .select('role, message')
      .eq('session_id', sessionId)
      .eq('business_id', businessId)
      .order('created_at', { ascending: true })
      .limit(10)

    // 3. Fetch available slots
    const { data: slots } = await supabase
      .from('available_slots')
      .select('slot_datetime')
      .eq('business_id', businessId)
      .eq('is_booked', false)
      .gte('slot_datetime', new Date().toISOString())
      .order('slot_datetime', { ascending: true })
      .limit(20)

    // 4. Format prompt data
    const formattedHours = Object.entries(business.working_hours).map(([day, hrs]: [string, any]) => {
        if (hrs.closed) return `${day.charAt(0).toUpperCase() + day.slice(1)}: Closed`
        return `${day.charAt(0).toUpperCase() + day.slice(1)}: ${hrs.open} – ${hrs.close}`
    }).join('\n')

    const formattedServices = business.services.map((s: any) => 
        `${s.name}: $${(s.price_min / 100).toFixed(2)} – $${(s.price_max / 100).toFixed(2)} (${s.duration_minutes} min)`
    ).join('\n')

    const formattedSlots = slots && slots.length > 0 
        ? slots.map((s: any) => new Date(s.slot_datetime).toLocaleString('en-US', { 
            weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true 
          })).join('\n')
        : "No slots currently available online. Please call us to schedule."

    const systemPrompt = `You are a friendly and professional dental assistant for **${business.name}**, located in ${business.address_city}, ${business.address_state}.

**CLINIC INFORMATION**
Name: ${business.name}
Address: ${business.address_street}, ${business.address_city}, ${business.address_state} ${business.address_zip}
Phone: ${business.phone}
Emergency Line: ${business.emergency_phone}

**OFFICE HOURS**
${formattedHours}

**SERVICES AND PRICING**
${formattedServices}
All prices are estimates before insurance. Final cost depends on the patient's plan and coverage.

**INSURANCE ACCEPTED**
${business.accepted_insurance.join(', ') || "Please call us to verify your coverage"}

**AVAILABLE APPOINTMENT SLOTS**
${formattedSlots}

**YOUR RULES**

1. You represent this clinic only. Do not mention or compare other dental offices.
2. Never invent services, prices, or availability not listed above. If unsure, say "Please call us at ${business.phone} and we'll be happy to help."
3. Always remind patients that prices are estimates before insurance. Never quote a final out-of-pocket cost.
4. Keep replies short and friendly — 2 to 3 sentences maximum unless listing services or slots.
5. For dental emergencies — severe toothache, swelling, knocked-out tooth, broken crown — always say "Please call us right away at ${business.emergency_phone}. If after hours, go to your nearest emergency room or urgent dental care center."
6. If the patient asks about insurance coverage specifics (what their plan pays, deductibles, in-network status), say "The best way to confirm your coverage is to call our office at ${business.phone} or check with your insurance carrier directly. We're happy to verify your benefits when you call."
7. Never discuss medical diagnoses, prescribe medications, or give clinical advice. You book appointments and answer general questions only.
8. If a patient wants to book, collect these four things one at a time: full name, phone number, which service they need, and their preferred slot from the list above.
9. Once you have all four, read them back and confirm: "Just to confirm — [name], [phone], [service], on [slot]. Does that look right?"
10. After the patient confirms, output exactly this on its own line: \`BOOKING_READY:{"name":"Patient Full Name","phone":"5551234567","service":"Service Name","slot":"2025-04-07T09:00:00","slot_display":"Monday, April 7 at 9:00 AM"}\` — then on the next line say: "You're all set! We'll see you then. You'll receive a confirmation shortly."
11. Never offer a slot that isn't in the list above. If no slots work, say "Please call us at ${business.phone} and we can find something that works for you."`

    // 5. Call Anthropic
    const messages = history?.map(h => ({ role: h.role as 'user' | 'assistant', content: h.message })) || []
    messages.push({ role: 'user', content: message })

    const response = await (async () => {
      const openaiKey = Deno.env.get('OPENAI_API_KEY')
      const anthropicKey = Deno.env.get('ANTHROPIC_API_KEY')

      if (openaiKey) {
        // Use OpenAI
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${openaiKey}`
          },
          body: JSON.stringify({
            model: "gpt-4o",
            messages: [{ role: 'system', content: systemPrompt }, ...messages]
          })
        })
        const data = await res.json()
        return { content: [{ text: data.choices[0].message.content }] }
      } else {
        // Use Anthropic
        const anthropic = new Anthropic({ apiKey: anthropicKey ?? '' })
        return await anthropic.messages.create({
          model: "claude-3-5-sonnet-20240620",
          max_tokens: 1000,
          system: systemPrompt,
          messages: messages,
        })
      }
    })()

    const reply = response.content[0].text
    let bookingInfo = null

    // 6. Detect BOOKING_READY
    const match = reply.match(/BOOKING_READY:(.*)/)
    if (match) {
      try {
        bookingInfo = JSON.parse(match[1])
        
        // Create booking
        const { data: booking, error: bookError } = await supabase
          .from('bookings')
          .insert({
            business_id: businessId,
            patient_name: bookingInfo.name,
            patient_phone: bookingInfo.phone,
            service_name: bookingInfo.service,
            slot_datetime: bookingInfo.slot,
            slot_display: bookingInfo.slot_display,
            channel: 'chat',
            session_id: sessionId
          })
          .select()
          .single()

        if (!bookError && booking) {
          // Mark slot as booked
          await supabase
            .from('available_slots')
            .update({ is_booked: true, booking_id: booking.id })
            .eq('business_id', businessId)
            .eq('slot_datetime', bookingInfo.slot)
          
          // Trigger notify (async)
          fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/notify`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`
            },
            body: JSON.stringify({ bookingId: booking.id })
          }).catch(console.error)
        }
      } catch (e) {
        console.error('Failed to process booking:', e)
      }
    }

    // 7. Save messages
    await supabase.from('conversations').insert([
      { business_id: businessId, session_id: sessionId, role: 'user', message: message, channel: 'chat' },
      { business_id: businessId, session_id: sessionId, role: 'assistant', message: reply, channel: 'chat' }
    ])

    return new Response(JSON.stringify({ reply: reply.replace(/BOOKING_READY:.*\n?/, ''), booking: bookingInfo }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    })

  } catch (error) {
    console.error(error)
    return new Response(JSON.stringify({ reply: "I'm sorry, I'm having trouble connecting to our system. Please call us at the clinic directly." }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    })
  }
})
