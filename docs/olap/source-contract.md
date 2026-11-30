# Source Contract

The Phase 1 submission was commit `08b4d8c9dc7df6aaba21a2547bda986bbb18ac59`. Phase 2 adds appointment creation time and a per-appointment version to the [OLTP appointment model](../../apps/api/prisma/schema.prisma).

## Appointment metadata

| Source | PostgreSQL type | Nullable | Meaning |
| --- | --- | --- | --- |
| `appointments.created_at` | `TIMESTAMPTZ(3)` | Yes | Absolute creation instant. PostgreSQL assigns it at insertion. `NULL` represents an unknown creation instant for appointments already present at migration. |
| `appointments.version` | `BIGINT` | No | Version of the state for the same `clinic_id` and `appointment_id`. Version `1` represents a newly inserted appointment or the initial observable state of a preexisting appointment. |

The [migration](../../apps/api/prisma/migrations/20261130000000_add_appointment_source_metadata/migration.sql) increments the version whenever the state changes, in the same transaction as the change. Cancellation and outcome registration keep the appointment's identity and creation time. Rescheduling increments the original appointment's version as it becomes `rescheduled` and inserts a separate `reserved` appointment with its own creation time, version `1`, and `previous_appointment_id` pointing to the original. See the [appointment write paths](../../apps/api/src/database/appointments.ts).
