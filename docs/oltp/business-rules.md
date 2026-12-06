# Business Rules

## Service Catalog Updates

A clinic administrator may edit a service's name, duration, and required specialty before any appointment references it. After that, a different duration or specialty requires a new service. Name corrections remain allowed for the same consultation type (`RF3`, `I4`).

Deactivation blocks new bookings. It preserves appointments and their history, including the option to reschedule an existing reservation with the inactive service.

## Appointment States and Rescheduling

A `reserved` appointment occupies the agenda. It may become `attended`, `absent`, `cancelled`, or `rescheduled`. Each of those states is final (`RF13`).

Rescheduling atomically changes the original to `rescheduled` and creates a linked reservation with a new identifier. The replacement keeps the clinic, patient, and service. It may change the date, time, or professional and may itself be rescheduled (`RF10`). See [Atomic Rescheduling](transactions-and-concurrency.md#atomic-rescheduling) for the transaction design.

Booking and rescheduling accept future whole-minute starts. Intervals include the start and exclude the end, so adjacent appointments do not overlap (`I1`, `I2`).

## Schedule Changes and Appointment Conflicts

Weekly schedule edits must preserve full coverage for every reserved appointment. A block must avoid every reserved appointment. Report conflicts and leave the schedule and appointments unchanged so the actor can resolve them before retrying (`RF5`, `I3`).

The block rule differs from `RF6`, which calls for creating a block before resolving its appointments. The current design avoids pending blocks and extra appointment states, but new bookings can enter before a retry.
