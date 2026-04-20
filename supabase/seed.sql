-- Seed Data for Bright Smiles Dental

INSERT INTO businesses (
    name, slug, email, phone, address_street, address_city, address_state, address_zip, emergency_phone, agent_greeting, working_hours, services, accepted_insurance
) VALUES (
    'Bright Smiles Dental',
    'bright-smiles',
    'owner@brightsmilesdental.com',
    '(555) 210-4400',
    '412 Oak Street, Suite 101',
    'Austin',
    'TX',
    '78701',
    '(555) 210-4400',
    'Hi! I''m the virtual assistant for Bright Smiles Dental. How can I help you today? 😊',
    '{
        "monday": {"open": "08:00", "close": "17:00", "closed": false},
        "tuesday": {"open": "08:00", "close": "17:00", "closed": false},
        "wednesday": {"open": "08:00", "close": "17:00", "closed": false},
        "thursday": {"open": "08:00", "close": "17:00", "closed": false},
        "friday": {"open": "08:00", "close": "14:00", "closed": false},
        "saturday": {"open": "00:00", "close": "00:00", "closed": true},
        "sunday": {"open": "00:00", "close": "00:00", "closed": true}
    }'::jsonb,
    '[
        {"id": "exam", "name": "New Patient Exam + X-rays", "description": "Comprehensive dental exam and digital x-rays.", "duration_minutes": 60, "price_min": 15000, "price_max": 25000, "currency": "USD", "available": true},
        {"id": "cleaning", "name": "Routine Cleaning (Adult)", "description": "Professional teeth cleaning for adults.", "duration_minutes": 60, "price_min": 8900, "price_max": 15000, "currency": "USD", "available": true},
        {"id": "whitening", "name": "Teeth Whitening (In-Office)", "description": "Professional in-office teeth whitening.", "duration_minutes": 90, "price_min": 30000, "price_max": 50000, "currency": "USD", "available": true},
        {"id": "filling", "name": "Composite Filling (1 surface)", "description": "Tooth-colored composite filling.", "duration_minutes": 45, "price_min": 15000, "price_max": 25000, "currency": "USD", "available": true},
        {"id": "root-canal", "name": "Root Canal (Single Canal)", "description": "Root canal treatment for a single canal tooth.", "duration_minutes": 90, "price_min": 70000, "price_max": 100000, "currency": "USD", "available": true},
        {"id": "crown", "name": "Crown (Porcelain)", "description": "Custom-fitted porcelain dental crown.", "duration_minutes": 60, "price_min": 100000, "price_max": 150000, "currency": "USD", "available": true},
        {"id": "invisalign", "name": "Invisalign Consultation", "description": "Free consultation for Invisalign clear aligners.", "duration_minutes": 30, "price_min": 0, "price_max": 0, "currency": "USD", "available": true},
        {"id": "emergency", "name": "Emergency Exam", "description": "Urgent dental exam for pain or injury.", "duration_minutes": 30, "price_min": 7500, "price_max": 15000, "currency": "USD", "available": true}
    ]'::jsonb,
    ARRAY['Delta Dental', 'Cigna', 'Aetna', 'MetLife', 'Guardian', 'United Concordia', 'Humana']
);
