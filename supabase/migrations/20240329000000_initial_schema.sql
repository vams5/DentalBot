-- Supabase Schema for Dental AI Agent

-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA "extensions";

-- 1. Businesses Table
CREATE TABLE businesses (
    id UUID PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
    created_at TIMESTAMPTZ DEFAULT now(),
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL,
    phone TEXT NOT NULL,
    address_street TEXT,
    address_city TEXT,
    address_state TEXT,
    address_zip TEXT,
    emergency_phone TEXT,
    working_hours JSONB DEFAULT '{}'::jsonb,
    services JSONB DEFAULT '[]'::jsonb,
    accepted_insurance TEXT[] DEFAULT '{}',
    agent_greeting TEXT,
    owner_id UUID REFERENCES auth.users(id),
    voice_enabled BOOLEAN DEFAULT false,
    vapi_assistant_id TEXT,
    vapi_phone_number TEXT,
    vapi_voice TEXT DEFAULT 'Savannah'
);

-- 2. Available Slots Table
CREATE TABLE available_slots (
    id UUID PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
    business_id UUID REFERENCES businesses(id) ON DELETE CASCADE,
    slot_datetime TIMESTAMPTZ NOT NULL,
    is_booked BOOLEAN DEFAULT false,
    booking_id UUID, -- Will be linked after booking
    UNIQUE(business_id, slot_datetime)
);

-- 3. Bookings Table
CREATE TABLE bookings (
    id UUID PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
    created_at TIMESTAMPTZ DEFAULT now(),
    business_id UUID REFERENCES businesses(id) ON DELETE CASCADE,
    patient_name TEXT NOT NULL,
    patient_phone TEXT NOT NULL,
    patient_email TEXT,
    service_name TEXT NOT NULL,
    slot_datetime TIMESTAMPTZ NOT NULL,
    slot_display TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'cancelled', 'completed')),
    notes TEXT,
    session_id TEXT,
    channel TEXT NOT NULL CHECK (channel IN ('chat', 'voice'))
);

-- Add foreign key to available_slots back to bookings
ALTER TABLE available_slots ADD CONSTRAINT fk_booking FOREIGN KEY (booking_id) REFERENCES bookings(id);

-- 4. Conversations Table
CREATE TABLE conversations (
    id UUID PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
    created_at TIMESTAMPTZ DEFAULT now(),
    business_id UUID REFERENCES businesses(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    message TEXT NOT NULL,
    metadata JSONB DEFAULT '{}'::jsonb,
    channel TEXT NOT NULL CHECK (channel IN ('chat', 'voice'))
);

-- Enable Row-Level Security
ALTER TABLE businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE available_slots ENABLE ROW LEVEL SECURITY;

-- RLS Policies
-- Owners can manage their own business
CREATE POLICY "Owners can manage their own business" ON businesses
    FOR ALL USING (auth.uid() = owner_id);

-- Owners can view bookings for their business
CREATE POLICY "Owners can view bookings" ON bookings
    FOR ALL USING (
        EXISTS (
            SELECT 1 FROM businesses WHERE id = bookings.business_id AND owner_id = auth.uid()
        )
    );

-- Owners can view conversations for their business
CREATE POLICY "Owners can view conversations" ON conversations
    FOR ALL USING (
        EXISTS (
            SELECT 1 FROM businesses WHERE id = conversations.business_id AND owner_id = auth.uid()
        )
    );

-- Anyone can see available slots (public read-only)
CREATE POLICY "Public can view slots" ON available_slots
    FOR SELECT USING (true);

-- Enable Realtime
ALTER PUBLICATION supabase_realtime ADD TABLE bookings;
ALTER PUBLICATION supabase_realtime ADD TABLE available_slots;
ALTER PUBLICATION supabase_realtime ADD TABLE conversations;
