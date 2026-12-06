# Data Model

## clinics

### Fields

- clinic_id UUID NOT NULL DEFAULT gen_random_uuid() (PK)
- name VARCHAR(200) NOT NULL
- time_zone VARCHAR(64) NOT NULL -- Named time zone, Ex: America/Costa_Rica, America/Bogota

### Constraints

- CHECK clinics_name_check: name <> ''

## clinic_availability_versions

### Fields

- clinic_id UUID NOT NULL (PK, FK->clinics.clinic_id)
- version BIGINT NOT NULL DEFAULT 0

### Constraints

- CHECK clinic_availability_versions_version_check: version >= 0

Initialize the row during clinic registration and increment `version` once per relevant transaction without resetting it.

## users

### Fields

- user_id UUID NOT NULL DEFAULT gen_random_uuid() (PK)
- identity_id VARCHAR(255) NOT NULL -- Keycloak user ID, no credentials
- clinic_id UUID NULL (FK->clinics.clinic_id) -- NULL only for platform_administrator
- role user_role NOT NULL -- Enum: platform_administrator, clinic_administrator, reception, healthcare_professional
- is_active BOOLEAN NOT NULL DEFAULT TRUE

### Constraints

- UNIQUE users_identity_id_key: (identity_id)
- UNIQUE users_clinic_user_key: (clinic_id, user_id)
- CHECK users_role_clinic_check: clinic_id must be NULL for platform_administrator and NOT NULL for all other roles

## specialties

### Fields

- specialty_id UUID NOT NULL DEFAULT gen_random_uuid() (PK)
- clinic_id UUID NOT NULL (FK->clinics.clinic_id)
- name VARCHAR(100) NOT NULL

### Constraints

- UNIQUE specialties_clinic_specialty_key: (clinic_id, specialty_id)
- UNIQUE specialties_clinic_name_key: (clinic_id, name)
- CHECK specialties_name_check: name <> ''

## professionals

### Fields

- professional_id UUID NOT NULL DEFAULT gen_random_uuid() (PK)
- clinic_id UUID NOT NULL (FK->clinics.clinic_id)
- user_id UUID NOT NULL (FK: (clinic_id, user_id) -> users(clinic_id, user_id))
- specialty_id UUID NOT NULL (FK: (clinic_id, specialty_id) -> specialties(clinic_id, specialty_id))

### Constraints

- UNIQUE professionals_clinic_professional_key: (clinic_id, professional_id)
- UNIQUE professionals_user_key: (clinic_id, user_id)

## services

### Fields

- service_id UUID NOT NULL DEFAULT gen_random_uuid() (PK)
- clinic_id UUID NOT NULL (FK->clinics.clinic_id)
- name VARCHAR(200) NOT NULL
- duration_minutes INTEGER NOT NULL
- specialty_id UUID NOT NULL (FK: (clinic_id, specialty_id) -> specialties(clinic_id, specialty_id))
- is_active BOOLEAN NOT NULL DEFAULT TRUE

### Constraints

- UNIQUE services_clinic_service_key: (clinic_id, service_id)
- UNIQUE services_clinic_name_key: (clinic_id, name)
- CHECK services_name_check: name <> ''
- CHECK services_duration_check: duration_minutes > 0

## professional_services

### Fields

- PK: (clinic_id, professional_id, service_id)
- clinic_id UUID NOT NULL (FK->clinics.clinic_id)
- professional_id UUID NOT NULL (FK: (clinic_id, professional_id) -> professionals(clinic_id, professional_id))
- service_id UUID NOT NULL (FK: (clinic_id, service_id) -> services(clinic_id, service_id))
- is_active BOOLEAN NOT NULL DEFAULT TRUE

Inactive associations remain stored for historical appointment references.

## professional_schedules

### Fields

- professional_schedule_id UUID NOT NULL DEFAULT gen_random_uuid() (PK)
- clinic_id UUID NOT NULL (FK->clinics.clinic_id)
- professional_id UUID NOT NULL (FK: (clinic_id, professional_id) -> professionals(clinic_id, professional_id))
- weekday SMALLINT NOT NULL -- ISO weekday, 1 = Monday, 7 = Sunday
- start_minute SMALLINT NOT NULL -- Minutes after local midnight, Ex: 480 = 08:00
- end_minute SMALLINT NOT NULL -- Exclusive local endpoint, Ex: 1020 = 17:00, 1440 = next midnight

### Constraints

- CHECK professional_schedules_weekday_check: weekday must be between 1 (Monday) and 7 (Sunday)
- CHECK professional_schedules_interval_check: start_minute must be at least 0, end_minute must not exceed 1440, and start_minute must be less than end_minute

## professional_blocks

### Fields

- professional_block_id UUID NOT NULL DEFAULT gen_random_uuid() (PK)
- clinic_id UUID NOT NULL (FK->clinics.clinic_id)
- professional_id UUID NOT NULL (FK: (clinic_id, professional_id) -> professionals(clinic_id, professional_id))
- start_at TIMESTAMPTZ(3) NOT NULL -- Absolute instant, inclusive endpoint
- end_at TIMESTAMPTZ(3) NOT NULL -- Absolute instant, exclusive endpoint

### Constraints

- CHECK professional_blocks_interval_check: start_at and end_at must be finite, and start_at must be earlier than end_at

## patients

### Fields

- patient_id UUID NOT NULL DEFAULT gen_random_uuid() (PK)
- clinic_id UUID NOT NULL (FK->clinics.clinic_id)
- identification VARCHAR(50) NOT NULL
- name VARCHAR(200) NOT NULL
- date_of_birth DATE NOT NULL
- email VARCHAR(320) NULL -- Sensitive contact data, NULL means not provided
- phone VARCHAR(32) NULL -- Sensitive contact data, preserve country prefix and leading zeros, NULL means not provided

### Constraints

- UNIQUE patients_clinic_patient_key: (clinic_id, patient_id)
- UNIQUE patients_identification_key: (clinic_id, identification)
- CHECK patients_identification_check: identification <> ''
- CHECK patients_name_check: name <> ''
- CHECK patients_contact_check: At least one of email or phone must be provided, and neither may be an empty string when provided

Application validation requires non-whitespace identification and name, a real `YYYY-MM-DD` birth date no later than today in the clinic's time zone, and at least one valid contact method. Validate each provided contact: email uses `name@domain.ext`; phone allows digits, spaces, hyphens, parentheses, and an optional leading `+`, with at least one digit. Preserve submitted text.

## appointments

### Fields

- appointment_id UUID NOT NULL DEFAULT gen_random_uuid() (PK)
- clinic_id UUID NOT NULL (FK->clinics.clinic_id)
- patient_id UUID NOT NULL (FK: (clinic_id, patient_id) -> patients(clinic_id, patient_id))
- professional_id UUID NOT NULL (FK: (clinic_id, professional_id) -> professionals(clinic_id, professional_id))
- service_id UUID NOT NULL (FK: (clinic_id, service_id) -> services(clinic_id, service_id), FK: (clinic_id, professional_id, service_id) -> professional_services(clinic_id, professional_id, service_id))
- start_at TIMESTAMPTZ(3) NOT NULL -- Absolute instant aligned to a whole UTC minute
- end_at TIMESTAMPTZ(3) NOT NULL -- Computed by the backend from start_at and service duration, exclusive endpoint
- state appointment_state NOT NULL DEFAULT 'reserved' -- Enum: reserved, attended, absent, cancelled, rescheduled
- previous_appointment_id UUID NULL (FK: (clinic_id, previous_appointment_id, patient_id, service_id) -> appointments(clinic_id, appointment_id, patient_id, service_id)) -- NULL for first appointments
- cancelled_by_user_id UUID NULL (FK: (clinic_id, cancelled_by_user_id) -> users(clinic_id, user_id)) -- Required only when cancelled
- cancellation_reason VARCHAR(500) NULL -- Required only when cancelled

### Constraints

- UNIQUE appointments_clinic_appointment_key: (clinic_id, appointment_id)
- UNIQUE appointments_replacement_target_key: (clinic_id, appointment_id, patient_id, service_id)
- UNIQUE appointments_previous_key: (clinic_id, previous_appointment_id) -- NULL predecessors remain distinct
- CHECK appointments_interval_check: start_at must be earlier than end_at
- CHECK appointments_minute_check: start_at must be aligned to a whole UTC minute
- CHECK appointments_previous_check: previous_appointment_id must differ from appointment_id when provided
- CHECK appointments_cancellation_check: Cancelled appointments must have cancelled_by_user_id and a nonempty cancellation_reason, all other states must have both fields NULL

## clinical_notes

### Fields

- appointment_id UUID NOT NULL (PK, FK: (clinic_id, appointment_id) -> appointments(clinic_id, appointment_id))
- clinic_id UUID NOT NULL (FK->clinics.clinic_id)
- content TEXT NOT NULL -- Sensitive clinical content, treating professional derived from the appointment

### Constraints

- UNIQUE clinical_notes_clinic_appointment_key: (clinic_id, appointment_id)
- CHECK clinical_notes_content_check: content <> ''

## audit_records

### Fields

- audit_record_id UUID NOT NULL DEFAULT gen_random_uuid() (PK)
- clinic_id UUID NOT NULL (FK->clinics.clinic_id)
- user_id UUID NOT NULL (FK: (clinic_id, user_id) -> users(clinic_id, user_id)) -- Acting user
- patient_id UUID NOT NULL (FK: (clinic_id, patient_id) -> patients(clinic_id, patient_id)) -- Affected patient
- resource audit_resource NOT NULL -- Enum: patient_contact, clinical_note
- appointment_id UUID NULL (FK: (clinic_id, appointment_id) -> clinical_notes(clinic_id, appointment_id)) -- Clinical note identifier, NULL for patient_contact
- action audit_action NOT NULL -- Enum: read, write
- occurred_at TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp() -- Absolute event instant, no sensitive payload copies

### Constraints

- CHECK audit_records_resource_check: appointment_id is required for clinical_note and must be NULL for patient_contact
- TRIGGER audit_records_append_only_guard: Reject every UPDATE, DELETE, or TRUNCATE statement before execution

## Entity-Relationship Diagram

```mermaid
erDiagram
    direction TB

    clinics ||--|| clinic_availability_versions : has_version
    clinics |o..o{ users : contains
    clinics ||..o{ specialties : owns
    clinics ||..o{ professionals : owns
    users ||..o| professionals : has_profile
    specialties ||..o{ professionals : classifies
    clinics ||..o{ services : owns
    specialties ||..o{ services : required_by
    clinics ||--o{ professional_services : owns
    professionals ||--o{ professional_services : authorized_for
    services ||--o{ professional_services : assigned_to
    clinics ||..o{ professional_schedules : owns
    professionals ||..o{ professional_schedules : works
    clinics ||..o{ professional_blocks : owns
    professionals ||..o{ professional_blocks : unavailable
    clinics ||..o{ patients : owns
    clinics ||..o{ appointments : owns
    patients ||..o{ appointments : books
    professionals ||..o{ appointments : attends
    services ||..o{ appointments : determines_duration
    professional_services ||..o{ appointments : authorizes
    users |o..o{ appointments : cancels
    appointments |o..o| appointments : replaced_by
    clinics ||..o{ clinical_notes : owns
    appointments ||--o| clinical_notes : has_note
    clinics ||..o{ audit_records : owns
    users ||..o{ audit_records : acts
    patients ||..o{ audit_records : affected_by
    clinical_notes |o..o{ audit_records : accessed_by

    clinics {
        UUID clinic_id PK
        VARCHAR(200) name
        VARCHAR(64) time_zone
    }

    clinic_availability_versions {
        UUID clinic_id PK, FK
        BIGINT version
    }

    users {
        UUID user_id PK
        VARCHAR(255) identity_id UK
        UUID clinic_id FK
        user_role role
        BOOLEAN is_active
    }

    specialties {
        UUID specialty_id PK
        UUID clinic_id FK
        VARCHAR(100) name
    }

    professionals {
        UUID professional_id PK
        UUID clinic_id FK
        UUID user_id FK
        UUID specialty_id FK
    }

    services {
        UUID service_id PK
        UUID clinic_id FK
        VARCHAR(200) name
        INTEGER duration_minutes
        UUID specialty_id FK
        BOOLEAN is_active
    }

    professional_services {
        UUID clinic_id PK, FK
        UUID professional_id PK, FK
        UUID service_id PK, FK
        BOOLEAN is_active
    }

    professional_schedules {
        UUID professional_schedule_id PK
        UUID clinic_id FK
        UUID professional_id FK
        SMALLINT weekday
        SMALLINT start_minute
        SMALLINT end_minute
    }

    professional_blocks {
        UUID professional_block_id PK
        UUID clinic_id FK
        UUID professional_id FK
        TIMESTAMPTZ(3) start_at
        TIMESTAMPTZ(3) end_at
    }

    patients {
        UUID patient_id PK
        UUID clinic_id FK
        VARCHAR(50) identification
        VARCHAR(200) name
        DATE date_of_birth
        VARCHAR(320) email
        VARCHAR(32) phone
    }

    appointments {
        UUID appointment_id PK
        UUID clinic_id FK
        UUID patient_id FK
        UUID professional_id FK
        UUID service_id FK
        TIMESTAMPTZ(3) start_at
        TIMESTAMPTZ(3) end_at
        appointment_state state
        UUID previous_appointment_id FK
        UUID cancelled_by_user_id FK
        VARCHAR(500) cancellation_reason
    }

    clinical_notes {
        UUID appointment_id PK, FK
        UUID clinic_id FK
        TEXT content
    }

    audit_records {
        UUID audit_record_id PK
        UUID clinic_id FK
        UUID user_id FK
        UUID patient_id FK
        audit_resource resource
        UUID appointment_id FK
        audit_action action
        TIMESTAMPTZ(3) occurred_at
    }
```

## Relationships

- Every clinic has one availability version. Clinic users belong to one clinic, while platform administrators have no clinic
- A clinic owns its specialties, professionals, services, associations, schedules, blocks, patients, appointments, notes, and audit records. Composite foreign keys keep their references within the clinic
- A professional requires one local user and one specialty. A user may have one professional profile. A service requires one specialty. Professionals and services have a many-to-many relationship through `professional_services`, with one row per pair
- A professional has many weekly intervals and blocks. A patient, a professional, a service, and their applicable professional-service association can each have many appointments. An appointment requires one of each and keeps its association even after deactivation
- Only cancelled appointments reference a cancelling user. Each replacement references one predecessor, and each rescheduled appointment has one direct replacement. Both appointments share their clinic, patient, and service
- An attended appointment may have one clinical note. Its treating professional is derived from the appointment
- An audit event identifies its acting user and affected patient. Clinical note events also reference one note through the appointment identifier

## Normalization

### First Normal Form (1NF)

Store atomic values under declared keys. Availability versions have one row per clinic, authorizations one row per professional-service pair, and schedules and blocks one row per interval.

### Second Normal Form (2NF)

A patient identified by `(clinic_id, identification)` has details that depend on both fields. Association activation depends on the professional-service pair. Service name and duration depend only on the service and stay in `services`. The association's redundant `clinic_id` is a deliberate exception.

### Third Normal Form (3NF)

Keep descriptive values with the entities that determine them. Clinic names and time zones stay in `clinics`, specialty names in `specialties`, and patient details and service definitions outside appointments. Clinical note content stays outside audit records. Foreign keys preserve these dependencies without copying the descriptive values.

### Deliberate Denormalizations

- Repeated `clinic_id` supports direct RLS and clinic-scoped relationships at the cost of redundant values and composite indexes. Composite foreign keys prevent disagreement. Examples include clinic ownership derived from a service's specialty or a schedule's professional
- Stored appointment ends support overlap checks without joining services. Derive the end from the start and service duration, then protect both the appointment interval and referenced duration
- Audit patient identifiers support direct filtering of note events. Validate that the patient matches the appointment
- Audit resource types explicitly identify the accessed data. A check keeps the type consistent with the optional note reference
