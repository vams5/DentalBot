import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7"

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
}

type RequestBody = {
  businessId?: string
  businessSlug?: string
  limit?: number
}

type BusinessRecord = {
  id: string
  name: string
  slug: string
  vapi_assistant_id: string | null
}

type BookingInfo = {
  booked: boolean
  name: string
  phone: string
  service: string
  slot_display: string
  slot_iso?: string
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders })
  }

  try {
    const body = (await req.json().catch(() => ({}))) as RequestBody

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    )

    const business = await resolveBusiness(supabase, body)
    if (!business.vapi_assistant_id) {
      throw new Error("Business does not have a Vapi assistant configured")
    }

    const calls = await fetchRecentCalls(Math.max((body.limit ?? 20) * 5, 50))
    const matchingCalls = calls
      .filter((call: any) => getAssistantId(call) === business.vapi_assistant_id)
      .filter((call: any) => hasEnded(call))
      .slice(0, body.limit ?? 20)

    const results = []

    for (const call of matchingCalls) {
      const sessionId = `voice_${call.id}`

      const { data: existingBooking } = await supabase
        .from("bookings")
        .select("id")
        .eq("session_id", sessionId)
        .maybeSingle()

      if (existingBooking) {
        results.push({ callId: call.id, status: "already-imported" })
        continue
      }

      const transcript = call.artifact?.transcript || call.transcript || ""
      const messages = call.artifact?.messages || call.messages || []

      if (!transcript.trim()) {
        results.push({ callId: call.id, status: "skipped-no-transcript" })
        continue
      }

      let bookingInfo = extractBookingDetailsFromCall(call, transcript)

      if (!bookingInfo) {
        try {
          bookingInfo = await extractBookingDetails(transcript)
        } catch (error) {
          results.push({
            callId: call.id,
            status: "failed-extraction",
            extractionError: error instanceof Error ? error.message : "Unknown extraction error",
            namedResults: Object.keys(collectNamedResults(call)),
            transcriptPreview: transcript.slice(0, 400),
          })
          continue
        }
      }
      if (!bookingInfo.booked) {
        results.push({ callId: call.id, status: "skipped-not-booked" })
        continue
      }

      const slotIso = await resolveSlotIso(supabase, business.id, bookingInfo.slot_iso, bookingInfo.slot_display)
      if (!slotIso) {
        results.push({ callId: call.id, status: "skipped-slot-not-found" })
        continue
      }

      const conversationRows = messages
        .map((message: any) => ({
          business_id: business.id,
          session_id: sessionId,
          role: message.role === "assistant" ? "assistant" : "user",
          message: message.message || message.content || "",
          channel: "voice",
        }))
        .filter((row: any) => row.message)

      if (conversationRows.length > 0) {
        const { error: conversationError } = await supabase.from("conversations").insert(conversationRows)
        if (conversationError) {
          console.error("Failed to save synced voice conversations:", conversationError)
        }
      }

      const { data: booking, error: bookingError } = await supabase
        .from("bookings")
        .insert({
          business_id: business.id,
          patient_name: bookingInfo.name,
          patient_phone: bookingInfo.phone,
          service_name: bookingInfo.service,
          slot_datetime: slotIso,
          slot_display: bookingInfo.slot_display || formatSlotDisplay(slotIso),
          channel: "voice",
          session_id: sessionId,
          status: "confirmed",
          notes: "Imported from Vapi call sync",
        })
        .select("id, patient_name, service_name, slot_display")
        .single()

      if (bookingError || !booking) {
        console.error("Failed to save synced voice booking:", bookingError)
        results.push({ callId: call.id, status: "failed-booking-insert" })
        continue
      }

      const { error: slotError } = await supabase
        .from("available_slots")
        .update({ is_booked: true, booking_id: booking.id })
        .eq("business_id", business.id)
        .eq("slot_datetime", slotIso)

      if (slotError) {
        console.error("Failed to mark slot booked during sync:", slotError)
      }

      fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/notify`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
        },
        body: JSON.stringify({
          bookingId: booking.id,
          eventType: "appointment-confirmed",
        }),
      }).catch(console.error)

      results.push({ callId: call.id, status: "imported", booking })
    }

    return jsonResponse({ business: { id: business.id, slug: business.slug }, results })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error"
    console.error("sync-vapi-calls error:", message)
    return jsonResponse({ error: message }, 400)
  }
})

async function resolveBusiness(
  supabase: ReturnType<typeof createClient>,
  body: RequestBody,
): Promise<BusinessRecord> {
  if (body.businessId) {
    const { data, error } = await supabase
      .from("businesses")
      .select("id, name, slug, vapi_assistant_id")
      .eq("id", body.businessId)
      .single()

    if (error || !data) throw new Error("Business not found")
    return data as BusinessRecord
  }

  if (body.businessSlug) {
    const { data, error } = await supabase
      .from("businesses")
      .select("id, name, slug, vapi_assistant_id")
      .eq("slug", body.businessSlug)
      .single()

    if (error || !data) throw new Error("Business not found")
    return data as BusinessRecord
  }

  throw new Error("businessId or businessSlug is required")
}

async function fetchRecentCalls(limit: number) {
  const apiKey = Deno.env.get("VAPI_API_KEY")
  if (!apiKey) {
    throw new Error("VAPI_API_KEY is not configured")
  }

  const res = await fetch("https://api.vapi.ai/call", {
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
  })

  if (!res.ok) {
    const errorText = await res.text()
    throw new Error(`Failed to fetch Vapi calls: ${errorText}`)
  }

  const data = await res.json()
  return Array.isArray(data) ? data.slice(0, Math.min(limit, 100)) : []
}

function getAssistantId(call: any) {
  return call.assistantId || call.assistant?.id || call.assistant?.assistantId || null
}

function hasEnded(call: any) {
  return Boolean(call.endedAt || call.status === "ended" || call.status === "completed")
}

async function extractBookingDetails(_transcript: string): Promise<BookingInfo | null> {
  throw new Error("Deterministic extraction did not find a confirmed booking")
}

function extractBookingDetailsFromCall(call: any, transcript: string): BookingInfo | null {
  // 1. Vapi analysisPlan structured data (most reliable)
  const analysis = call.analysis || {}
  const structuredData: Record<string, unknown> = analysis.structuredData || call.artifact?.structuredData || {}

  const namedResults = collectNamedResults(call)

  const summary =
    (typeof analysis.summary === 'string' && analysis.summary.trim()) ||
    (typeof namedResults["Call Summary"] === "string" ? namedResults["Call Summary"] : transcript)
  const summaryLower = summary.toLowerCase()

  const hasNegative =
    summaryLower.includes("without a confirmed appointment") ||
    summaryLower.includes("no appointment was scheduled") ||
    summaryLower.includes("did not proceed with booking") ||
    summaryLower.includes("no appointment was booked") ||
    summaryLower.includes("call ended without")

  const structuredBooked =
    structuredData["Appointment Booked"] === true ||
    (normalizeBoolean(namedResults["Appointment Booked"]) ||
      normalizeString(namedResults["Booking Status"]) === "booked") &&
    !hasNegative

  const messages = call.artifact?.messages || call.messages || []
  const confirmationMessage = findConfirmationMessage(messages, transcript)
  const transcriptBooked = Boolean(confirmationMessage)

  const appointmentBooked = (structuredBooked || transcriptBooked) && !hasNegative

  if (!appointmentBooked) {
    return null
  }

  // Extract from structured data first
  const nameFromStructured = typeof structuredData["Patient Name"] === "string" ? structuredData["Patient Name"].trim() : ""
  const phoneRaw = typeof structuredData["Patient Phone"] === "string" ? structuredData["Patient Phone"] : ""
  const phoneFromStructured = spokenPhoneToDigits(phoneRaw)
  const serviceFromStructured = typeof structuredData["Service Name"] === "string" ? structuredData["Service Name"].trim() : ""
  const slotFromStructured = typeof structuredData["Appointment Slot"] === "string" ? structuredData["Appointment Slot"].trim() : ""

  const confirmationDetails = extractConfirmationDetails(confirmationMessage)
  const nameFromMessages = extractPromptAnswer(messages, /(full name|your full name|your name)/i)
  const phoneFromMessages = spokenPhoneToDigits(extractPromptAnswer(messages, /(phone number|best number|reach you|contact number)/i))
  const serviceFromMessages = extractPromptAnswer(
    messages,
    /(what service|service are you|service will you|what kind of appointment|what type of appointment|what are you looking to schedule|what brings you in)/i,
  )

  const name = firstNonEmpty(
    nameFromStructured,
    confirmationDetails.name,
    nameFromMessages,
    extractNameFromSummary(summary),
  )
  const service = normalizeServiceName(firstNonEmpty(
    serviceFromStructured,
    confirmationDetails.service,
    serviceFromMessages,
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
    return null
  }

  const phone = phoneFromStructured || phoneFromMessages || "0000000000"

  return {
    booked: true,
    name,
    phone,
    service,
    slot_display: slotDisplay,
    slot_iso: undefined,
  }
}

function collectNamedResults(value: any, acc: Record<string, unknown> = {}) {
  if (!value || typeof value !== "object") {
    return acc
  }

  if ("name" in value && "result" in value && typeof value.name === "string") {
    acc[value.name] = value.result
  }

  for (const nestedValue of Object.values(value)) {
    collectNamedResults(nestedValue, acc)
  }

  return acc
}

function normalizeBoolean(value: unknown) {
  if (typeof value === "boolean") {
    return value
  }

  if (typeof value === "string") {
    return value.trim().toLowerCase() === "true"
  }

  return false
}

function normalizeString(value: unknown) {
  return typeof value === "string" ? value.trim().toLowerCase() : ""
}

function normalizeServiceName(service: string) {
  const cleaned = service.trim().toLowerCase()

  if (cleaned.includes("clean")) {
    return "Routine Cleaning (Adult)"
  }

  if (cleaned.includes("new patient") || cleaned.includes("exam")) {
    return "New Patient Exam + X-rays"
  }

  if (cleaned.includes("filling")) {
    return "Composite Filling (1 surface)"
  }

  return service.trim()
}

function extractPromptAnswer(messages: any[], promptPattern: RegExp) {
  for (let index = 0; index < messages.length - 1; index += 1) {
    const current = messages[index]
    const next = messages[index + 1]
    const currentText = current?.message || current?.content || ""
    const nextText = next?.message || next?.content || ""

    if (current?.role === "assistant" && promptPattern.test(currentText) && next?.role === "user" && nextText) {
      return nextText.trim()
    }
  }

  return ""
}

function spokenPhoneToDigits(text: string) {
  if (!text.trim()) {
    return ""
  }

  const directDigits = text.replace(/\D/g, "")
  if (directDigits.length >= 10) {
    return directDigits.slice(-10)
  }

  const tokenMap: Record<string, string> = {
    zero: "0",
    oh: "0",
    o: "0",
    one: "1",
    two: "2",
    three: "3",
    four: "4",
    five: "5",
    six: "6",
    seven: "7",
    eight: "8",
    nine: "9",
  }

  const digits = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .map((token) => tokenMap[token] ?? "")
    .join("")

  if (digits.length >= 10) {
    return digits.slice(0, 10)
  }

  return ""
}

function normalizeSlotDisplay(slotText: string) {
  return slotText
    .replace(/(\d+)(st|nd|rd|th)/gi, "$1")
    .replace(/\bfirst\b/gi, "1")
    .replace(/\bsecond\b/gi, "2")
    .replace(/\bthird\b/gi, "3")
    .replace(/\bfourth\b/gi, "4")
    .replace(/\bfifth\b/gi, "5")
    .replace(/\bsixth\b/gi, "6")
    .replace(/\bseventh\b/gi, "7")
    .replace(/\beighth\b/gi, "8")
    .replace(/\bninth\b/gi, "9")
    .replace(/\btenth\b/gi, "10")
    .replace(/\beleventh\b/gi, "11")
    .replace(/\btwelfth\b/gi, "12")
    .replace(/\bthirteenth\b/gi, "13")
    .replace(/\bfourteenth\b/gi, "14")
    .replace(/\bfifteenth\b/gi, "15")
    .replace(/\bsixteenth\b/gi, "16")
    .replace(/\bseventeenth\b/gi, "17")
    .replace(/\beighteenth\b/gi, "18")
    .replace(/\bnineteenth\b/gi, "19")
    .replace(/\btwentieth\b/gi, "20")
    .replace(/\btwenty first\b/gi, "21")
    .replace(/\btwenty second\b/gi, "22")
    .replace(/\btwenty third\b/gi, "23")
    .replace(/\btwenty fourth\b/gi, "24")
    .replace(/\btwenty fifth\b/gi, "25")
    .replace(/\btwenty sixth\b/gi, "26")
    .replace(/\btwenty seventh\b/gi, "27")
    .replace(/\btwenty eighth\b/gi, "28")
    .replace(/\btwenty ninth\b/gi, "29")
    .replace(/\bthirtieth\b/gi, "30")
    .replace(/\bthirty first\b/gi, "31")
    .replace(/\beight thirty\b/gi, "8:30")
    .replace(/\bnine thirty\b/gi, "9:30")
    .replace(/\bten thirty\b/gi, "10:30")
    .replace(/\beleven thirty\b/gi, "11:30")
    .replace(/\btwelve thirty\b/gi, "12:30")
    .replace(/\bone thirty\b/gi, "1:30")
    .replace(/\btwo thirty\b/gi, "2:30")
    .replace(/\bthree thirty\b/gi, "3:30")
    .replace(/\bfour thirty\b/gi, "4:30")
    .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+pm\b/gi, (_match, hour) => `${spokenHourToNumber(hour)}:00 PM`)
    .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+am\b/gi, (_match, hour) => `${spokenHourToNumber(hour)}:00 AM`)
    .replace(/\b(\d{1,2})\s*pm\b/gi, "$1:00 PM")
    .replace(/\b(\d{1,2})\s*am\b/gi, "$1:00 AM")
    .replace(/\b(am|pm)\b.*$/i, "$1")
    .replace(/\s+/g, " ")
    .trim()
}

function spokenHourToNumber(value: string) {
  const lookup: Record<string, string> = {
    one: "1",
    two: "2",
    three: "3",
    four: "4",
    five: "5",
    six: "6",
    seven: "7",
    eight: "8",
    nine: "9",
    ten: "10",
    eleven: "11",
    twelve: "12",
  }

  return lookup[value.toLowerCase()] ?? value
}

function firstNonEmpty(...values: Array<string | undefined>) {
  return values.find((value) => Boolean(value?.trim()))?.trim() ?? ""
}

function findConfirmationMessage(messages: any[], transcript: string) {
  const assistantMessages = messages
    .filter((message: any) => message?.role === "assistant")
    .map((message: any) => (message.message || message.content || "").trim())
    .filter(Boolean)

  const directMatch = assistantMessages.find((text: string) =>
    /i have you down for|i have you scheduled for|i(?:'ve| have) booked you|you're all set for|you are all set for|scheduled you for|booked you for|your appointment is confirmed|confirmed your appointment|appointment is set for|i've got you down/i.test(text),
  )

  if (directMatch) {
    return directMatch
  }

  const transcriptMatch = transcript.match(/AI:\s*((?:Okay,?\s*)?(?:so\s*)?I have you.+?)(?:\n|$)/i)
  return transcriptMatch?.[1] ?? ""
}

function extractConfirmationDetails(text: string) {
  if (!text) {
    return { name: "", service: "", slotDisplay: "" }
  }

  const compact = text.replace(/\s+/g, " ").trim()

  // Pattern 1: "I have you down for [name], [service], on [slot]"
  const p1 = compact.match(/i have you down for\s+(.+?),\s+(.+?),\s+on\s+(.+?)(?:[.?!]| does that work| is that right| is that correct|$)/i)
  if (p1) {
    return { name: p1[1].trim(), service: p1[2].trim(), slotDisplay: p1[3].trim() }
  }

  // Pattern 2: "I have you scheduled for [service] on [slot]"
  const p2 = compact.match(/i have you scheduled for\s+(.+?)\s+on\s+(.+?)(?:[.?!]| does that work|$)/i)
  if (p2) {
    return { name: "", service: p2[1].trim(), slotDisplay: p2[2].trim() }
  }

  // Pattern 3: "I've got you down for [name], [service], on [slot]"
  const p3 = compact.match(/i(?:'ve| have) got you down for\s+(.+?),\s+(.+?),\s+on\s+(.+?)(?:[.?!]| does that work|$)/i)
  if (p3) {
    return { name: p3[1].trim(), service: p3[2].trim(), slotDisplay: p3[3].trim() }
  }

  // Pattern 4: "you're all set for [service] on [slot]"
  const p4 = compact.match(/you(?:'re| are) all set for\s+(.+?)\s+on\s+(.+?)(?:[.?!]|$)/i)
  if (p4) {
    return { name: "", service: p4[1].trim(), slotDisplay: p4[2].trim() }
  }

  // Pattern 5: "I've booked you for [service] on [slot]"
  const p5 = compact.match(/i(?:'ve| have) booked you for\s+(.+?)\s+on\s+(.+?)(?:[.?!]|$)/i)
  if (p5) {
    return { name: "", service: p5[1].trim(), slotDisplay: p5[2].trim() }
  }

  // Pattern 6: "booked for [service] on [slot]" (loose fallback)
  const p6 = compact.match(/booked (?:you )?for\s+(.+?)\s+on\s+(.+?)(?:[.?!]|$)/i)
  if (p6) {
    return { name: "", service: p6[1].trim(), slotDisplay: p6[2].trim() }
  }

  return {
    name: "",
    service: "",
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
      .from("available_slots")
      .select("slot_datetime")
      .eq("business_id", businessId)
      .eq("slot_datetime", slotIso)
      .maybeSingle()

    if (data?.slot_datetime) {
      return data.slot_datetime
    }
  }

  const { data: slots } = await supabase
    .from("available_slots")
    .select("slot_datetime")
    .eq("business_id", businessId)
    .eq("is_booked", false)
    .order("slot_datetime", { ascending: true })

  if (!slots?.length) {
    return null
  }

  if (slotDisplay) {
    const normalizedTarget = canonicalizeSlotDisplay(slotDisplay)
    const matched = slots.find((slot) => matchesSlotDisplay(formatSlotDisplay(slot.slot_datetime), normalizedTarget))
    if (matched) {
      return matched.slot_datetime
    }
  }

  return null
}

function formatSlotDisplay(slotDatetime: string) {
  return new Date(slotDatetime).toLocaleString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })
}

function canonicalizeSlotDisplay(value: string) {
  return normalizeSlotDisplay(value)
    .toLowerCase()
    .replace(/(\d+)(st|nd|rd|th)/g, "$1")
    .replace(/[,]/g, "")
    .replace(/\bat\b/g, "")
    .replace(/\s+/g, " ")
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
  const weekday = value.match(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i)?.[1]?.toLowerCase() ?? ""
  const monthDay = value.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}\b/i)?.[0]?.toLowerCase() ?? ""
  const time = value.match(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i)?.[0]?.replace(/\s+/g, " ").toLowerCase() ?? ""

  return { weekday, monthDay, time }
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  })
}
