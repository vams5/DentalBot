import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7"

const VAPI_API_KEY = Deno.env.get('vapi_api_key')

type BookingInfo = {
  booked: boolean
  name: string
  phone: string
  service: string
  slot_display: string
  slot_iso?: string
}

serve(async (req) => {
  try {
    // 1. Verify Vapi API key when configured.
    if (VAPI_API_KEY) {
      const signature = req.headers.get('x-vapi-secret')
      const authHeader = req.headers.get('authorization')
      const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null

      if (signature !== VAPI_API_KEY && bearerToken !== VAPI_API_KEY) {
        return new Response('Unauthorized', { status: 401 })
      }
    }

    const body = await req.json()
    const { message } = body

    // 2. Only process end-of-call-report
    if (message.type !== 'end-of-call-report') {
      return new Response('OK', { status: 200 })
    }

    const call = message.call
    // Check both metadata and HTTP headers for businessId
    const businessId = call.assistant?.metadata?.businessId || req.headers.get('businessid')
    const transcript = message.artifact?.transcript || message.transcript || ''
    const messages = message.artifact?.messages || message.messages || []

    if (!businessId) {
      console.error('businessId missing in metadata and headers')
      return new Response(JSON.stringify({ error: 'businessId missing' }), { status: 400 })
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    // 3. Save every message to conversations
    const conversationMessages = messages.map((m: any) => ({
      business_id: businessId,
      session_id: `voice_${call.id}`,
      role: m.role === 'assistant' ? 'assistant' : 'user',
      message: m.message || m.content || '',
      channel: 'voice'
    }))

    if (conversationMessages.length > 0) {
      const { error: conversationError } = await supabase.from('conversations').insert(conversationMessages)
      if (conversationError) {
        console.error('Failed to save voice conversations:', conversationError)
      }
    }

    const sessionId = `voice_${call.id}`
    const { data: existingBooking } = await supabase
      .from('bookings')
      .select('id')
      .eq('session_id', sessionId)
      .maybeSingle()

    if (existingBooking) {
      return new Response('OK', { status: 200 })
    }

    const extractionResult = extractBookingDetailsFromPayload(message, transcript, messages)

    if (!extractionResult?.booked) {
      console.log('Voice webhook did not find a confirmed booking for call:', call.id, 'Extraction result:', JSON.stringify(extractionResult))
      return new Response('OK', { status: 200 })
    }
    console.log('Successfully extracted booking details for call:', call.id, 'Details:', JSON.stringify(extractionResult))


    const slotIso = await resolveSlotIso(supabase, businessId, extractionResult.slot_iso, extractionResult.slot_display)
    if (!slotIso) {
      console.error('Voice webhook could not match slot:', extractionResult.slot_display, 'for businessId:', businessId, 'Call ID:', call.id)
      return new Response('OK', { status: 200 })
    }
    console.log('Successfully resolved slot ISO for call:', call.id, 'Slot ISO:', slotIso)


    // 4. Create booking row
    const { data: booking, error: bookError } = await supabase
      .from('bookings')
      .insert({
        business_id: businessId,
        patient_name: extractionResult.name,
        patient_phone: extractionResult.phone,
        service_name: extractionResult.service,
        slot_datetime: slotIso,
        slot_display: extractionResult.slot_display || formatSlotDisplay(slotIso),
        channel: 'voice',
        session_id: sessionId,
        status: 'confirmed',
        notes: 'Created from Vapi end-of-call webhook'
      })
      .select()
      .single()

    if (bookError) {
      console.error('Failed to save voice booking:', bookError)
      return new Response('OK', { status: 200 })
    }

    const { error: slotError } = await supabase
      .from('available_slots')
      .update({ is_booked: true, booking_id: booking.id })
      .eq('business_id', businessId)
      .eq('slot_datetime', slotIso)

    if (slotError) {
      console.error('Failed to mark slot booked for voice booking:', slotError)
    }

    // Trigger notify (async)
    fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/notify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`
      },
      body: JSON.stringify({ bookingId: booking.id, eventType: 'appointment-confirmed' })
    }).catch(console.error)

    return new Response('OK', { status: 200 })

  } catch (error) {
    console.error(error)
    return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
})

function extractBookingDetailsFromPayload(message: any, transcript: string, messages: any[]): BookingInfo | null {
  // 1. Vapi analysisPlan structured data (most reliable — extracted by a separate LLM at end of call)
  const analysis = message.analysis || {}
  const structuredData: Record<string, unknown> = analysis.structuredData || message.artifact?.structuredData || {}

  const namedResults = collectNamedResults(message)

  // Use Vapi analysis summary if available, else fall back to tool-result summary or raw transcript
  const summary =
    (typeof analysis.summary === 'string' && analysis.summary.trim()) ||
    (typeof namedResults['Call Summary'] === 'string' ? namedResults['Call Summary'] : transcript)
  const summaryLower = summary.toLowerCase()

  const hasNegative =
    summaryLower.includes('without a confirmed appointment') ||
    summaryLower.includes('no appointment was scheduled') ||
    summaryLower.includes('did not proceed with booking') ||
    summaryLower.includes('no appointment was booked') ||
    summaryLower.includes('call ended without')

  // Check structured data first (from analysisPlan — set by Vapi's post-call analysis LLM)
  const structuredBooked =
    structuredData['Appointment Booked'] === true ||
    normalizeBoolean(namedResults['Appointment Booked']) ||
    normalizeString(namedResults['Booking Status']) === 'booked'

  // Fallback: detect booking from confirmation phrase in messages/transcript
  const confirmationMessage = findConfirmationMessage(messages, transcript)
  const transcriptBooked = Boolean(confirmationMessage)

  const appointmentBooked = (structuredBooked || transcriptBooked) && !hasNegative

  if (!appointmentBooked) {
    console.log('Voice webhook: no booking detected.',
      '| structuredBooked:', structuredBooked,
      '| transcriptBooked:', transcriptBooked,
      '| structuredData:', JSON.stringify(structuredData),
      '| confirmationMessage:', confirmationMessage?.slice(0, 120))
    return null
  }

  // Extract details — structured data wins, then confirmation message, then heuristic parsing
  const nameFromStructured = typeof structuredData['Patient Name'] === 'string' ? structuredData['Patient Name'].trim() : ''
  const phoneRaw = typeof structuredData['Patient Phone'] === 'string' ? structuredData['Patient Phone'] : ''
  const phoneFromStructured = spokenPhoneToDigits(phoneRaw)
  const serviceFromStructured = typeof structuredData['Service Name'] === 'string' ? structuredData['Service Name'].trim() : ''
  const slotFromStructured = typeof structuredData['Appointment Slot'] === 'string' ? structuredData['Appointment Slot'].trim() : ''

  const confirmationDetails = extractConfirmationDetails(confirmationMessage)

  const name = firstNonEmpty(
    nameFromStructured,
    confirmationDetails.name,
    extractPromptAnswer(messages, /(full name|your full name|your name)/i),
    extractNameFromSummary(summary),
  )
  const phone =
    phoneFromStructured ||
    spokenPhoneToDigits(extractPromptAnswer(messages, /(phone number|best number|reach you|contact number)/i)) ||
    '0000000000'
  const service = normalizeServiceName(firstNonEmpty(
    serviceFromStructured,
    confirmationDetails.service,
    extractPromptAnswer(messages, /(what service|service are you|service will you|what kind of appointment|what type of appointment|what are you looking to schedule|what brings you in)/i),
    extractServiceFromSummary(summary),
    extractServiceFromTranscript(transcript),
  ))
  const slotDisplay = normalizeSlotDisplay(firstNonEmpty(
    slotFromStructured,
    confirmationDetails.slotDisplay,
    extractSlotFromSummary(summary),
    extractSlotFromTranscript(transcript),
  ))

  if (!name || !service || !slotDisplay || !looksLikeSlot(slotDisplay)) {
    console.log('Voice webhook: extraction incomplete.',
      '| name:', name,
      '| service:', service,
      '| slotDisplay:', slotDisplay,
      '| looksLikeSlot:', looksLikeSlot(slotDisplay),
      '| structuredData:', JSON.stringify(structuredData))
    return null
  }

  console.log('Voice webhook: extracted booking.',
    '| name:', name,
    '| service:', service,
    '| slot:', slotDisplay,
    '| source:', structuredBooked ? 'structuredData' : 'transcript')

  return {
    booked: true,
    name,
    phone,
    service,
    slot_display: slotDisplay,
  }
}

function collectNamedResults(value: any, acc: Record<string, unknown> = {}) {
  if (!value || typeof value !== 'object') {
    return acc
  }

  if ('name' in value && 'result' in value && typeof value.name === 'string') {
    acc[value.name] = value.result
  }

  for (const nestedValue of Object.values(value)) {
    collectNamedResults(nestedValue, acc)
  }

  return acc
}

function normalizeBoolean(value: unknown) {
  if (typeof value === 'boolean') {
    return value
  }

  if (typeof value === 'string') {
    return value.trim().toLowerCase() === 'true'
  }

  return false
}

function normalizeString(value: unknown) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function extractPromptAnswer(messages: any[], promptPattern: RegExp) {
  for (let index = 0; index < messages.length - 1; index += 1) {
    const current = messages[index]
    const next = messages[index + 1]
    const currentText = current?.message || current?.content || ''
    const nextText = next?.message || next?.content || ''

    if (current?.role === 'assistant' && promptPattern.test(currentText) && next?.role === 'user' && nextText) {
      return nextText.trim()
    }
  }

  return ''
}

function spokenPhoneToDigits(text: string) {
  if (!text.trim()) {
    return ''
  }

  const directDigits = text.replace(/\D/g, '')
  if (directDigits.length >= 10) {
    return directDigits.slice(-10)
  }

  const tokenMap: Record<string, string> = {
    zero: '0',
    oh: '0',
    o: '0',
    one: '1',
    two: '2',
    three: '3',
    four: '4',
    five: '5',
    six: '6',
    seven: '7',
    eight: '8',
    nine: '9',
  }

  const digits = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .map((token) => tokenMap[token] ?? '')
    .join('')

  if (digits.length >= 10) {
    return digits.slice(0, 10)
  }

  return ''
}

function findConfirmationMessage(messages: any[], transcript: string) {
  const assistantMessages = messages
    .filter((message: any) => message?.role === 'assistant')
    .map((message: any) => (message.message || message.content || '').trim())
    .filter(Boolean)

  const directMatch = assistantMessages.find((text: string) =>
    /i have you down for|i have you scheduled for|i(?:'ve| have) booked you|you're all set for|you are all set for|scheduled you for|booked you for|your appointment is confirmed|confirmed your appointment|appointment is set for|i've got you down/i.test(text),
  )

  if (directMatch) {
    return directMatch
  }

  const transcriptMatch = transcript.match(/AI:\s*((?:Okay,?\s*)?(?:so\s*)?I have you.+?)(?:\n|$)/i)
  return transcriptMatch?.[1] ?? ''
}

function extractConfirmationDetails(text: string) {
  if (!text) {
    return { name: '', service: '', slotDisplay: '' }
  }

  const compact = text.replace(/\s+/g, ' ').trim()

  // Pattern 1: "I have you down for [name], [service], on [slot]" (canonical voice prompt format)
  const p1 = compact.match(/i have you down for\s+(.+?),\s+(.+?),\s+on\s+(.+?)(?:[.?!]| does that work| is that right| is that correct|$)/i)
  if (p1) {
    return { name: p1[1].trim(), service: p1[2].trim(), slotDisplay: p1[3].trim() }
  }

  // Pattern 2: "I have you scheduled for [service] on [slot]"
  const p2 = compact.match(/i have you scheduled for\s+(.+?)\s+on\s+(.+?)(?:[.?!]| does that work|$)/i)
  if (p2) {
    return { name: '', service: p2[1].trim(), slotDisplay: p2[2].trim() }
  }

  // Pattern 3: "I've got you down for [name], [service], on [slot]"
  const p3 = compact.match(/i(?:'ve| have) got you down for\s+(.+?),\s+(.+?),\s+on\s+(.+?)(?:[.?!]| does that work|$)/i)
  if (p3) {
    return { name: p3[1].trim(), service: p3[2].trim(), slotDisplay: p3[3].trim() }
  }

  // Pattern 4: "you're all set for [service] on [slot]"
  const p4 = compact.match(/you(?:'re| are) all set for\s+(.+?)\s+on\s+(.+?)(?:[.?!]|$)/i)
  if (p4) {
    return { name: '', service: p4[1].trim(), slotDisplay: p4[2].trim() }
  }

  // Pattern 5: "I've booked you for [service] on [slot]"
  const p5 = compact.match(/i(?:'ve| have) booked you for\s+(.+?)\s+on\s+(.+?)(?:[.?!]|$)/i)
  if (p5) {
    return { name: '', service: p5[1].trim(), slotDisplay: p5[2].trim() }
  }

  // Pattern 6: "booked for [service] on [slot]" (loose fallback)
  const p6 = compact.match(/booked (?:you )?for\s+(.+?)\s+on\s+(.+?)(?:[.?!]|$)/i)
  if (p6) {
    return { name: '', service: p6[1].trim(), slotDisplay: p6[2].trim() }
  }

  // No name/service pattern matched — try to at least extract a slot
  return {
    name: '',
    service: '',
    slotDisplay: extractSlotFromSummary(compact),
  }
}

function extractNameFromSummary(summary: string) {
  return firstNonEmpty(
    summary.match(/^(.+?) called to schedule/i)?.[1],
    summary.match(/^(.+?) scheduled/i)?.[1],
    summary.match(/patient(?:'s)? name (?:is|was)\s+(.+?)(?:,|\.|$)/i)?.[1],
  )
}

function extractServiceFromSummary(summary: string) {
  return firstNonEmpty(
    summary.match(/schedule(?: an?| the)?\s+(.+?)\s+appointment/i)?.[1],
    summary.match(/schedule(?: an?| the)?\s+(.+?)(?: on| at| for Monday| for Tuesday| for Wednesday| for Thursday| for Friday| for Saturday| for Sunday|,|\.|$)/i)?.[1],
    summary.match(/booked(?: an?| the)?\s+(.+?)\s+(?:appointment|for)/i)?.[1],
  )
}

function extractServiceFromTranscript(transcript: string) {
  return firstNonEmpty(
    transcript.match(/User:\s*(?:can you|could you|i(?: want to| wanna| would like to| need to)?|please)?\s*(?:schedule|book|make).+?appointment(?: for)?\s+(.+?)(?:\s+on\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)|[?.!]|$)/i)?.[1],
    transcript.match(/User:\s*(?:i(?: want to| wanna| would like to| need to)?\s*)?(?:schedule|book|make)\s+(?:a|an)?\s+(.+?)\s+appointment/i)?.[1],
    transcript.match(/(?:cleaning|new patient exam|filling)/i)?.[0],
  )
}

function extractSlotFromSummary(summary: string) {
  return firstNonEmpty(
    summary.match(/appointment was booked for\s+(.+?)(?:, and|\.|$)/i)?.[1],
    summary.match(/(?:booked|scheduled)\s+for\s+(.+?)(?:, and|\.|$)/i)?.[1],
    summary.match(/on\s+((?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday).+?)(?:, and|\.|$)/i)?.[1],
  )
}

function extractSlotFromTranscript(transcript: string) {
  return firstNonEmpty(
    transcript.match(/AI:\s*(?:Okay,?\s*)?so I have you down for.+?\son\s+(.+?)(?:\.| does that work|$)/i)?.[1],
    transcript.match(/User:\s*(?:can you|could you|i(?: want to| wanna| would like to| need to)?|please)?\s*(?:schedule|book|make).+?\s+on\s+((?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday).+?)(?:[?.!]|$)/i)?.[1],
    transcript.match(/User:\s*((?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday).+?(?:am|pm))\b/i)?.[1],
  )
}

function normalizeServiceName(service: string) {
  const cleaned = service.trim().toLowerCase()

  if (cleaned.includes('clean')) {
    return 'Routine Cleaning (Adult)'
  }

  if (cleaned.includes('new patient') || cleaned.includes('exam')) {
    return 'New Patient Exam + X-rays'
  }

  if (cleaned.includes('filling')) {
    return 'Composite Filling (1 surface)'
  }

  return service.trim()
}

function normalizeSlotDisplay(slotText: string) {
  return slotText
    .replace(/(\d+)(st|nd|rd|th)/gi, '$1')
    .replace(/\beight thirty\b/gi, '8:30')
    .replace(/\bnine thirty\b/gi, '9:30')
    .replace(/\bten thirty\b/gi, '10:30')
    .replace(/\beleven thirty\b/gi, '11:30')
    .replace(/\btwelve thirty\b/gi, '12:30')
    .replace(/\bone thirty\b/gi, '1:30')
    .replace(/\btwo thirty\b/gi, '2:30')
    .replace(/\bthree thirty\b/gi, '3:30')
    .replace(/\bfour thirty\b/gi, '4:30')
    .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+pm\b/gi, (_match, hour) => `${spokenHourToNumber(hour)}:00 PM`)
    .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+am\b/gi, (_match, hour) => `${spokenHourToNumber(hour)}:00 AM`)
    .replace(/\b(\d{1,2})\s*pm\b/gi, '$1:00 PM')
    .replace(/\b(\d{1,2})\s*am\b/gi, '$1:00 AM')
    .replace(/\b(am|pm)\b.*$/i, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function spokenHourToNumber(value: string) {
  const lookup: Record<string, string> = {
    one: '1',
    two: '2',
    three: '3',
    four: '4',
    five: '5',
    six: '6',
    seven: '7',
    eight: '8',
    nine: '9',
    ten: '10',
    eleven: '11',
    twelve: '12',
  }

  return lookup[value.toLowerCase()] ?? value
}

function firstNonEmpty(...values: Array<string | undefined>) {
  return values.find((value) => Boolean(value?.trim()))?.trim() ?? ''
}

function looksLikeSlot(value: string) {
  return /(monday|tuesday|wednesday|thursday|friday|saturday|sunday)/i.test(value) && /(am|pm|\d:\d{2})/i.test(value)
}

async function resolveSlotIso(
  supabase: ReturnType<typeof createClient>,
  businessId: string,
  slotIso?: string,
  slotDisplay?: string,
) {
  if (slotIso) {
    const { data } = await supabase
      .from('available_slots')
      .select('slot_datetime')
      .eq('business_id', businessId)
      .eq('slot_datetime', slotIso)
      .maybeSingle()

    if (data?.slot_datetime) {
      return data.slot_datetime
    }
  }

  const { data: slots } = await supabase
    .from('available_slots')
    .select('slot_datetime')
    .eq('business_id', businessId)
    .eq('is_booked', false)
    .order('slot_datetime', { ascending: true })

  if (!slots?.length || !slotDisplay) {
    return null
  }

  const normalizedTarget = canonicalizeSlotDisplay(slotDisplay)
  const matched = slots.find((slot) => matchesSlotDisplay(formatSlotDisplay(slot.slot_datetime), normalizedTarget))
  return matched?.slot_datetime ?? null
}

function formatSlotDisplay(slotDatetime: string) {
  return new Date(slotDatetime).toLocaleString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
}

function canonicalizeSlotDisplay(value: string) {
  return normalizeSlotDisplay(value)
    .toLowerCase()
    .replace(/(\d+)(st|nd|rd|th)/g, '$1')
    .replace(/[,]/g, '')
    .replace(/\bat\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function matchesSlotDisplay(slotDisplay: string, normalizedTarget: string) {
  const normalizedSlot = canonicalizeSlotDisplay(slotDisplay)

  if (!normalizedTarget || !normalizedSlot) {
    return false
  }

  if (
    normalizedSlot === normalizedTarget ||
    normalizedSlot.includes(normalizedTarget) ||
    normalizedTarget.includes(normalizedSlot)
  ) {
    return true
  }

  const targetParts = extractSlotParts(normalizedTarget)
  const slotParts = extractSlotParts(normalizedSlot)

  if (!targetParts.time || !slotParts.time) {
    return false
  }

  if (targetParts.time !== slotParts.time) {
    return false
  }

  if (targetParts.weekday && slotParts.weekday && targetParts.weekday !== slotParts.weekday) {
    return false
  }

  if (targetParts.monthDay && slotParts.monthDay && targetParts.monthDay !== slotParts.monthDay) {
    return false
  }

  return true
}

function extractSlotParts(value: string) {
  const weekday = value.match(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i)?.[1]?.toLowerCase() ?? ''
  const monthDay = value.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}\b/i)?.[0]?.toLowerCase() ?? ''
  const time = value.match(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i)?.[0]?.replace(/\s+/g, ' ').toLowerCase() ?? ''

  return { weekday, monthDay, time }
}
