# Source Contract

The Phase 1 submission was commit `08b4d8c9dc7df6aaba21a2547bda986bbb18ac59`. Phase 2 adds appointment creation time, a per-appointment version, and a dedicated PostgreSQL reader. See the [OLTP schema](../../apps/api/prisma/schema.prisma).

## Extraction schema

| Source | PostgreSQL type | Nullable | Meaning |
| --- | --- | --- | --- |
| `appointments.clinic_id` | `UUID` | No | Clinic responsible for the appointment. |
| `appointments.appointment_id` | `UUID` | No | Appointment identifier. |
| `appointments.professional_id` | `UUID` | No | Professional scheduled to provide care. |
| `appointments.service_id` | `UUID` | No | Service booked for the appointment. |
| `appointments.created_at` | `TIMESTAMPTZ(3)` | Yes | Absolute creation instant. PostgreSQL assigns it at insertion. `NULL` represents an unknown creation instant for appointments already present at migration. |
| `appointments.start_at` | `TIMESTAMPTZ(3)` | No | Inclusive start of scheduled care. |
| `appointments.end_at` | `TIMESTAMPTZ(3)` | No | Exclusive end of scheduled care. |
| `appointments.state` | `appointment_state` | No | Current state (`reserved`, `attended`, `absent`, `cancelled`, or `rescheduled`). |
| `appointments.previous_appointment_id` | `UUID` | Yes | Appointment this row replaces within the same clinic. `NULL` denotes an appointment created without a predecessor. |
| `appointments.version` | `BIGINT` | No | Version of the state for the same `clinic_id` and `appointment_id`. Version `1` represents a newly inserted appointment or the initial observable state of a preexisting appointment. |
| `clinics.clinic_id` | `UUID` | No | Clinic identifier. |
| `clinics.name` | `VARCHAR(200)` | No | Clinic name. |
| `clinics.time_zone` | `VARCHAR(64)` | No | Named time zone used to interpret the clinic's local schedule. |
| `professionals.clinic_id` | `UUID` | No | Clinic that owns the professional profile. |
| `professionals.professional_id` | `UUID` | No | Professional identifier. |
| `professionals.specialty_id` | `UUID` | No | Specialty currently assigned to the professional. |
| `services.clinic_id` | `UUID` | No | Clinic that offers the service. |
| `services.service_id` | `UUID` | No | Service identifier. |
| `services.specialty_id` | `UUID` | No | Specialty required to provide the service. |
| `services.name` | `VARCHAR(200)` | No | Service name. |
| `services.duration_minutes` | `INTEGER` | No | Catalog duration of the service in minutes. |
| `specialties.clinic_id` | `UUID` | No | Clinic that owns the specialty. |
| `specialties.specialty_id` | `UUID` | No | Specialty identifier. |
| `specialties.name` | `VARCHAR(100)` | No | Specialty name. |

Represent appointment instants in UTC. Use `clinics.time_zone` to interpret local dates and times. Join dimensions and appointment predecessors by `clinic_id` and the referenced identifier.

## Appointment changes

The [appointment metadata migration](../../apps/api/prisma/migrations/20261130000000_add_appointment_source_metadata/migration.sql) increments the version whenever the state changes, in the same transaction as the change. Cancellation and outcome registration keep the appointment's identity and creation time. Rescheduling increments the original appointment's version as it becomes `rescheduled` and inserts a separate `reserved` appointment with its own creation time, version `1`, and `previous_appointment_id` pointing to the original. See the [appointment write paths](../../apps/api/src/database/appointments.ts).

## Reader permissions

The [reader migration](../../apps/api/prisma/migrations/20261130010000_add_olap_reader/migration.sql) creates `medical_data_hub_olap_reader` for the trusted extraction service. PostgreSQL grants `SELECT` on the listed columns and applies reader-specific policies on those five tables to allow reads across clinics. The role has no API role memberships or RLS bypass privilege. Its default session time zone is UTC.

After deploying the migration, provision the reader password through a privileged PostgreSQL connection. In `psql`, use `\password medical_data_hub_olap_reader` to enter it interactively. Supply the resulting connection credentials to the extraction service through its environment.

Use only the listed columns in analytical outputs. Keep patient identifiers and contacts, clinical notes, user identifiers, cancellation metadata, and credentials out of analytical data and logs. Use synthetic records for verification.
