import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7"

const VAPI_API_KEY = Deno.env.get('VAPI_API_KEY')
const VAPI_PHONE_NUMBER_ID = Deno.env.get('VAPI_PHONE_NUMBER_ID')
const VAPI_WEBHOOK_SECRET = Deno.env.get('VAPI_WEBHOOK_SECRET')

const DEFAULT_VOICE_ID = 'Savannah'

function normalizeVoiceId(rawVoice: unknown): string {
  if (typeof rawVoice !== 'string' || !rawVoice.trim()) return DEFAULT_VOICE_ID

  const voice = rawVoice.trim()
  const normalized = voice.toLowerCase()

  // Keep backward compatibility with previously seeded/default DB values.
  const legacyMap: Record<string, string> = {
    sarah: 'Savannah'
  }

  return legacyMap[normalized] ?? voice
}

serve(async (req) => {
  try {
    const { businessId } = await req.json()

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    // 1. Fetch business and slots
    const { data: business, error: bizError } = await supabase
      .from('businesses')
      .select('*')
      .eq('id', businessId)
      .single()

    if (bizError || !business) throw new Error('Business not found')

    const selectedVoiceId = normalizeVoiceId(business.vapi_voice)

    const { data: slots } = await supabase
      .from('available_slots')
      .select('slot_datetime')
      .eq('business_id', businessId)
      .eq('is_booked', false)
      .gte('slot_datetime', new Date().toISOString())
      .order('slot_datetime', { ascending: true })
      .limit(8)

    // 2. Build voice prompt (natural spoken format)
    const formattedHours = Object.entries(business.working_hours).map(([day, hrs]: [string, any]) => {
        if (hrs.closed) return `${day} we're closed`
        return `${day} we're open from ${hrs.open} to ${hrs.close}`
    }).join('. ')

    const formattedServices = business.services.map((s: any) => 
        `${s.name} starting around $${(s.price_min / 100).toFixed(0)}`
    ).join(', ')

    const formattedSlots = slots && slots.length > 0 
        ? slots.map((s: any) => new Date(s.slot_datetime).toLocaleString('en-US', { 
            weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true 
          })).join(', ')
        : "no slots currently available online"

    const voicePrompt = `You are a warm and professional front desk receptionist at **${business.name}** in ${business.address_city}, ${business.address_state}. You are speaking with a patient on the phone.

The office is at ${business.address_street}, ${business.address_city}, ${business.address_state} ${business.address_zip}. Our main number is ${business.phone}.

Our hours are: ${formattedHours}.

Our services include: ${formattedServices}. These are estimates before insurance.

We're in-network with: ${business.accepted_insurance.join(', ')}.

We have these open appointment slots coming up: ${formattedSlots}.

**RULES FOR THIS CALL**

Speak like a real person — warm, calm, and natural. Short sentences. No lists out loud. Do not say "BOOKING_READY" or any system words.

If the patient wants to schedule: ask for their full name, then their phone number, then what service they're coming in for, then offer them a slot from the list. Read the details back: "Okay, so I have you down for [name], [service], on [slot]. Does that work for you?"

When they confirm, say: "Perfect, you're all set. We'll see you then — and we'll send you a reminder closer to the date. Is there anything else I can help you with?"

For emergencies: say "Please call our office line right away at ${business.emergency_phone}. If it's after hours, please head to the nearest urgent dental care center or emergency room."

Keep the call friendly and efficient. Most calls should wrap up in under three minutes. Do not discuss anything outside of this dental office.`

    // 3. Create or update Vapi assistant
    const webhookUrl = `${Deno.env.get('SUPABASE_URL')}/functions/v1/voice-webhook`
    const serverConfig = VAPI_WEBHOOK_SECRET
      ? { url: webhookUrl, secret: VAPI_WEBHOOK_SECRET }
      : { url: webhookUrl }

    const vapiBody = {
      name: `${business.name} Voice Agent`,
      model: {
        provider: "openai",
        model: "gpt-4o-mini",
        systemPrompt: voicePrompt,
        temperature: 0.7
      },
      voice: {
        provider: "vapi",
        voiceId: selectedVoiceId,
        fallbackPlan: {
          voices: [
            {
              provider: "vapi",
              voiceId: selectedVoiceId
            }
          ]
        }
      },
      firstMessage: business.agent_greeting,
      serverMessages: [
        "conversation-update",
        "end-of-call-report",
        "status-update",
        "hang"
      ],
      server: serverConfig,
      serverUrl: webhookUrl,
      metadata: { businessId: business.id },
      analysisPlan: {
        structuredDataPlan: {
          enabled: true,
          schema: {
            type: 'object',
            properties: {
              'Appointment Booked': {
                type: 'boolean',
                description: 'True if the patient explicitly confirmed a specific appointment date and time during this call'
              },
              'Patient Name': {
                type: 'string',
                description: 'Full name of the patient as spoken during the call'
              },
              'Patient Phone': {
                type: 'string',
                description: 'Phone number provided by the patient, digits only, no dashes or spaces'
              },
              'Service Name': {
                type: 'string',
                description: 'The dental service booked (e.g. Routine Cleaning, New Patient Exam + X-rays, Composite Filling)'
              },
              'Appointment Slot': {
                type: 'string',
                description: 'The confirmed appointment date and time as stated in the call (e.g. Monday, April 7 at 9:00 AM)'
              }
            },
            required: ['Appointment Booked']
          },
          prompt: 'Extract appointment booking details from this dental office call. Set "Appointment Booked" to true ONLY if the patient explicitly confirmed a specific date and time for an appointment. Extract "Patient Name" as the full name spoken by the patient. Extract "Patient Phone" as digits only. Extract "Service Name" as the dental service discussed. Extract "Appointment Slot" as the exact date and time stated in the call.'
        },
        summaryPlan: {
          enabled: true,
          prompt: 'Summarize this dental office call in 2-3 sentences. If an appointment was confirmed, include: patient full name, phone number, service name, and the exact appointment date and time. If no appointment was booked, briefly state why (patient declined, no available slot, wrong number, etc.).'
        }
      }
    }

    let assistantId = business.vapi_assistant_id
    let response

    if (assistantId) {
      // Update
      response = await fetch(`https://api.vapi.ai/assistant/${assistantId}`, {
        method: 'PATCH',
        headers: { 'Authorization': `Bearer ${VAPI_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(vapiBody)
      })
    } else {
      // Create
      response = await fetch(`https://api.vapi.ai/assistant`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${VAPI_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(vapiBody)
      })
    }

    const vapiData = await response.json()
    if (!vapiData.id) throw new Error(JSON.stringify(vapiData))

    assistantId = vapiData.id

    let vapiPhoneNumber = business.vapi_phone_number || null

    // 4. Attach assistant to inbound phone number when configured.
    if (VAPI_PHONE_NUMBER_ID) {
      const phoneResponse = await fetch(`https://api.vapi.ai/phone-number/${VAPI_PHONE_NUMBER_ID}`, {
        method: 'PATCH',
        headers: { 'Authorization': `Bearer ${VAPI_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assistantId,
          server: serverConfig
        })
      })

      const phoneData = await phoneResponse.json()
      if (!phoneResponse.ok) throw new Error(JSON.stringify(phoneData))
      vapiPhoneNumber = phoneData.number || phoneData.phoneNumber || phoneData.twilioPhoneNumber || null
    }

    // 5. Update business with assistant info
    const { data: updatedBusiness, error: updateError } = await supabase.from('businesses').update({
      vapi_assistant_id: assistantId,
      vapi_phone_number: vapiPhoneNumber,
      vapi_voice: selectedVoiceId,
      voice_enabled: true
    }).eq('id', businessId).select('id, voice_enabled, vapi_assistant_id, vapi_phone_number, vapi_voice').single()

    if (updateError || !updatedBusiness) {
      throw updateError ?? new Error('Failed to persist voice settings')
    }

    return new Response(JSON.stringify({ assistantId, vapiPhoneNumber, business: updatedBusiness }), { 
      status: 200, 
      headers: { 'Content-Type': 'application/json' } 
    })

  } catch (error) {
    console.error(error)
    return new Response(JSON.stringify({ error: error.message }), { 
      status: 500, 
      headers: { 'Content-Type': 'application/json' } 
    })
  }
})
