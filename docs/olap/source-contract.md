# Source Contract

Phase 1 commit `08b4d8c9dc7df6aaba21a2547bda986bbb18ac59`. Phase 2 adds `created_at`, `version`, and a read-only account. [OLTP schema](../../apps/api/prisma/schema.prisma)

| Table | Columns and PostgreSQL types |
| --- | --- |
| `appointments` | UUID: `clinic_id`, `appointment_id`, `professional_id`, `service_id`, `previous_appointment_id`. TIMESTAMPTZ(3): `created_at`, `start_at`, `end_at`. `state` (appointment_state), `version` (BIGINT) |
| `clinics` | UUID: `clinic_id`. `name` (VARCHAR(200)), `time_zone` (VARCHAR(64)) |
| `professionals` | UUID: `clinic_id`, `professional_id`, `specialty_id` |
| `services` | UUID: `clinic_id`, `service_id`, `specialty_id`. `name` (VARCHAR(200)), `duration_minutes` (INTEGER) |
| `specialties` | UUID: `clinic_id`, `specialty_id`. `name` (VARCHAR(100)) |

Only `created_at` (unknown on old rows) and `previous_appointment_id` (no linked appointment) can be null. Times are in UTC. Use `clinics.time_zone` for local dates. Join by clinic and entity ID.

New appointments start at version 1. Cancellation and outcomes update the state and version in one transaction. Rescheduling marks the original `rescheduled` and creates a `reserved` appointment with its own creation time and a link to the original. The other states are `attended`, `absent`, and `cancelled`. [Version migration](../../apps/api/prisma/migrations/20261130000000_add_appointment_source_metadata/migration.sql), [appointment writes](../../apps/api/src/database/appointments.ts)

The [reader role](../../apps/api/prisma/migrations/20261130010000_add_olap_reader/migration.sql) can select only these columns across clinics. It uses UTC and has no write access or RLS bypass. [Local setup](analytical-environment.md)

Use synthetic records. Keep patient IDs, contacts, notes, user IDs, cancellation details, and secrets out of analytical files and logs.
