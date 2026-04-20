import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7"

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
}

const allowedStatuses = new Set(["pending", "confirmed", "cancelled", "completed"])

type RequestBody = {
  action?: "list" | "create-booking" | "update-status"
  bookingId?: string
  businessId?: string
  businessSlug?: string
  patientName?: string
  patientPhone?: string
  serviceName?: string
  slotDatetime?: string
  status?: "pending" | "confirmed" | "cancelled" | "completed"
}

type BusinessRecord = {
  id: string
  name: string
  slug: string
  services: Array<{ id?: string; name: string }>
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders })
  }

  try {
    const body = (await req.json().catch(() => ({}))) as RequestBody
    const action = body.action ?? "list"

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    )

    const business = await resolveBusiness(supabase, body)

    if (action === "update-status") {
      if (!body.bookingId) {
        throw new Error("bookingId is required")
      }

      if (!body.status || !allowedStatuses.has(body.status)) {
        throw new Error("status must be one of pending, confirmed, cancelled, completed")
      }

      const { data: updatedBooking, error } = await supabase
        .from("bookings")
        .update({ status: body.status })
        .eq("id", body.bookingId)
        .eq("business_id", business.id)
        .select("id, status")
        .single()

      if (error) throw error

      if (body.status === "confirmed" && updatedBooking?.id) {
        fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/notify`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
          },
          body: JSON.stringify({
            bookingId: updatedBooking.id,
            eventType: "appointment-confirmed",
          }),
        }).catch(console.error)
      }

      return jsonResponse({ success: true })
    }

    if (action === "create-booking") {
      if (!body.patientName?.trim()) {
        throw new Error("patientName is required")
      }

      if (!body.patientPhone?.trim()) {
        throw new Error("patientPhone is required")
      }

      if (!body.serviceName?.trim()) {
        throw new Error("serviceName is required")
      }

      if (!body.slotDatetime) {
        throw new Error("slotDatetime is required")
      }

      const { data: slot, error: slotError } = await supabase
        .from("available_slots")
        .select("slot_datetime, is_booked")
        .eq("business_id", business.id)
        .eq("slot_datetime", body.slotDatetime)
        .single()

      if (slotError || !slot) {
        throw new Error("Selected slot was not found")
      }

      if (slot.is_booked) {
        throw new Error("Selected slot is already booked")
      }

      const slotDisplay = formatSlotDisplay(slot.slot_datetime)

      const { data: booking, error: bookingError } = await supabase
        .from("bookings")
        .insert({
          business_id: business.id,
          patient_name: body.patientName.trim(),
          patient_phone: body.patientPhone.trim(),
          service_name: body.serviceName.trim(),
          slot_datetime: slot.slot_datetime,
          slot_display: slotDisplay,
          status: "pending",
          channel: "chat",
          notes: "Created manually from dashboard",
          session_id: `dashboard_${crypto.randomUUID()}`,
        })
        .select("id, patient_name, patient_phone, service_name, slot_display, status, channel")
        .single()

      if (bookingError || !booking) {
        throw bookingError ?? new Error("Unable to create booking")
      }

      const { error: slotUpdateError } = await supabase
        .from("available_slots")
        .update({ is_booked: true, booking_id: booking.id })
        .eq("business_id", business.id)
        .eq("slot_datetime", slot.slot_datetime)
        .eq("is_booked", false)

      if (slotUpdateError) throw slotUpdateError

      return jsonResponse({ success: true, booking })
    }

    await syncVoiceCalls(business)

    const { data: bookings, error: bookingsError } = await supabase
      .from("bookings")
      .select("id, patient_name, patient_phone, service_name, slot_display, status, channel")
      .eq("business_id", business.id)
      .order("slot_datetime", { ascending: false })

    if (bookingsError) throw bookingsError

    const { data: slots, error: slotsError } = await supabase
      .from("available_slots")
      .select("slot_datetime")
      .eq("business_id", business.id)
      .eq("is_booked", false)
      .gte("slot_datetime", new Date().toISOString())
      .order("slot_datetime", { ascending: true })
      .limit(50)

    if (slotsError) throw slotsError

    return jsonResponse({
      bookings: bookings ?? [],
      business,
      availableSlots: (slots ?? []).map((slot) => ({
        slot_datetime: slot.slot_datetime,
        slot_display: formatSlotDisplay(slot.slot_datetime),
      })),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error"
    console.error("dashboard-bookings error:", message)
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
      .select("id, name, slug, services")
      .eq("id", body.businessId)
      .single()

    if (error || !data) {
      throw new Error("Business not found")
    }

    return data as BusinessRecord
  }

  if (body.businessSlug) {
    const { data, error } = await supabase
      .from("businesses")
      .select("id, name, slug, services")
      .eq("slug", body.businessSlug)
      .single()

    if (error || !data) {
      throw new Error("Business not found")
    }

    return data as BusinessRecord
  }

  const { data, error } = await supabase
    .from("businesses")
    .select("id, name, slug, services")
    .order("created_at", { ascending: true })
    .limit(1)
    .single()

  if (error || !data) {
    throw new Error("Business not found")
  }

  return data as BusinessRecord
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

async function syncVoiceCalls(business: BusinessRecord) {
  const supabaseUrl = Deno.env.get("SUPABASE_URL")
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")

  if (!supabaseUrl || !serviceRoleKey) {
    return
  }

  try {
    const response = await fetch(`${supabaseUrl}/functions/v1/sync-vapi-calls`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${serviceRoleKey}`,
        "apikey": serviceRoleKey,
      },
      body: JSON.stringify({
        businessId: business.id,
        businessSlug: business.slug,
        limit: 12,
      }),
    })

    if (!response.ok) {
      console.error("dashboard-bookings voice sync failed:", await response.text())
    }
  } catch (error) {
    console.error("dashboard-bookings voice sync error:", error)
  }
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
