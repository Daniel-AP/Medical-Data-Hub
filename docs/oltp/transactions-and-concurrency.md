# Transactions and Concurrency

Each SQL phase uses an explicit isolation level, a scoped connection, and current authorization. Hold locks through commit or rollback. When locks are needed, acquire users, services, professionals, patients, appointments, and the clinic availability version in that order. Sort rows of the same kind by identifier and lock each once at the strongest required mode.

Commit domain writes, required audit events, and availability-version changes together. Release the connection before sending the response. Follow [transaction context](#transactional-clinic-and-permission-context), [cache coordination](#transaction-and-cache-coordination), and [retry rules](#conflicts-deadlocks-and-retries) for the shared boundaries.

Patient, user, service, professional specialty, and association activation edits apply only supplied fields to the locked current state. Validate the resulting record and preserve omitted values. Explicit `NULL` clears only nullable fields. Different-field edits can coexist if their combined state is valid. A later same-field assignment may overwrite an earlier one. The design accepts this tradeoff to avoid original-value comparisons and edit-version counters. Weekly schedules replace the complete week.

## Overlapping Bookings

### Concurrency Risk

Two transactions can both see an empty interval. Locking matching appointments cannot protect an interval with no rows. A professional-only lock would still allow overlapping bookings for the same patient with different professionals (`RF9`, `I1`, `I2`).

### Transaction Design

1. Use `READ COMMITTED`. Protect the service and eligibility under [catalog and authorization rules](#concurrent-service-and-professional-authorization-changes). Acquire `FOR NO KEY UPDATE` on the same-clinic professional, then the patient
2. Use fresh queries after locking. Derive the appointment end from the service duration. Require complete schedule coverage, no overlapping blocks, and no overlapping same-clinic reservations for either the professional or patient
3. Immediately before insertion, require a whole-minute start strictly later than the wall clock. Insert a `reserved` appointment

For example, two requests for tomorrow's last 10:00 slot serialize on the professional row. The second checks again and sees the winner's reservation. Acceptance requires a reproducible race with exactly one winner, plus a race for the same patient across professionals.

Under `READ COMMITTED`, each post-lock statement sees reservations committed during the wait. Professional and patient locks allow unrelated bookings to proceed, though the version row can still contend. A shared professional or patient serializes bookings even across dates. 

## Atomic Rescheduling

### Concurrency Risk

Separate commits can leave the original without a replacement or leave both appointments active. Competing transitions can also make an earlier `reserved` check stale (`RF10`, `RF13`).

### Transaction Design

1. Use `READ COMMITTED`. Read the original's references for lock preparation. Lock the source and destination professionals and the patient with `FOR NO KEY UPDATE`, then lock the original appointment in the same mode
2. Confirm that the locked original remains `reserved` and its clinic, professional, patient, and service match the preliminary references. Derive the replacement's clinic, patient, and service from it
3. Apply the booking checks to the destination, excluding only the original from professional and patient overlap checks. The existing service may be inactive, but the destination professional must be eligible and the service duration still determines the end
4. Mark the original `rescheduled` without changing its interval or predecessor. Recheck the future whole-minute start immediately before inserting the new `reserved` appointment. Its predecessor links to the original, and uniqueness permits one direct replacement

The original lock protects the transition throughout validation. A conditional update would defer the state check. A destination conflict rolls back both writes. One version increment covers both the released and occupied intervals (`I7`).

## Concurrent Appointment State Transitions

### Concurrency Risk

Cancellation, rescheduling, and outcome registration can race. A later transition must observe the committed state before it can act (`RF10` through `RF13`).

### Transaction Design

1. Use `READ COMMITTED`. For cancellation and outcomes, lock the same-clinic appointment with `FOR NO KEY UPDATE`. Check that it remains `reserved` and the actor is authorized
2. For cancellation, write the state, nonempty reason, and authenticated cancelling user together (`RF11`)
3. For an outcome, require the current clock to be strictly past the start after lock waits. Set `attended` or `absent`, with both cancellation fields left null (`RF12`)

Clinic administrators and reception may register outcomes for any appointment in their clinic. Healthcare professionals may register outcomes only for their own appointments.

Cancellation and outcomes remove occupation, so they only need the appointment lock. Rescheduling adds occupation and follows [its agenda lock order](#atomic-rescheduling).

## Concurrent Weekly Schedule Changes

### Concurrency Risk

A booking can enter hours being removed. Two complete-week replacements can also overwrite edits to different weekdays (`RF5`, `I3`).

### Transaction Design

1. Use `READ COMMITTED`. Lock the same-clinic professional with `FOR NO KEY UPDATE` and check the actor's permission
2. Validate the complete proposed week, including interval bounds. Use clinic-local time and allow adjacent intervals to provide continuous coverage
3. Query all current reservations for that professional, including past appointments still in `reserved`. Reject and report appointments that lose any coverage. Otherwise replace the week atomically

The professional lock coordinates with booking and rescheduling even when the week has no rows. Cancellation and outcomes only remove reservations, so no appointment locks are needed. A still-uncommitted cancellation can cause a conservative rejection. The later successful replacement wins without an original-week check.

## Concurrent Schedule Block Creation

### Concurrency Risk

A block and a reservation can both pass separate checks and then occupy the same interval (`RF6`, `I3`).

### Transaction Design

1. Use `READ COMMITTED`. Lock the same-clinic professional with `FOR NO KEY UPDATE` and check the actor's permission
2. Validate finite endpoints and positive duration. Check fresh reservations using half-open overlap rules
3. Report conflicts without creating a block or changing appointments. Otherwise insert the block for the locked professional

Use the same professional lock as bookings and weekly edits, with no additional appointment or patient locks. A cancellation in progress can cause a conservative rejection. The [business rules](business-rules.md#schedule-changes-and-appointment-conflicts) record the unresolved difference from `RF6`.

## Concurrent Service and Professional Authorization Changes

### Concurrency Risk

A booking can race with the first duration change or use an association whose activation or specialty changes during validation (`RF3`, `RF4`, `I4`).

### Transaction Design

Use `READ COMMITTED` and lock services before professionals. Bookings and rescheduling take `FOR SHARE` on the service and use the professional lock from their agenda protocol. Catalog edits take `FOR NO KEY UPDATE` on the service. Association writes take `FOR SHARE` on the service and `FOR NO KEY UPDATE` on the professional. Professional specialty edits take `FOR NO KEY UPDATE` on the professional.

- **Booking and rescheduling.** Validate matching specialties and an active association under lock. Booking requires an active service. Rescheduling may retain an inactive service. Both use the protected duration
- **Service edits.** Only name, duration, required specialty, and activation are mutable. Before changing duration or specialty, reject if any appointment references the service. A specialty change also requires disabling its active associations first. Service deactivation keeps both appointments and associations. Service edits advance the clinic availability version only when duration or required specialty changes
- **Professional edits.** Only specialty is mutable. Disable active associations before changing it, preserving inactive associations and historical appointments. Changing a professional's specialty leaves the clinic availability version unchanged
- **Association writes.** Creation requires a new pair. Creation or reactivation requires matching specialties. Deactivation requires no remaining reservations for the pair. Preserve the row and its historical references. Creating an association or changing its activity advances the clinic availability version once

Shared service locks allow parallel readers while preventing catalog edits. The professional lock protects associations even before a row exists. No appointment lock is needed for deactivation checks because concurrent cancellations and outcomes only remove reservations. Keeping inactive associations preserves the appointment foreign key. User activity and role checks follow [clinic and user management](#clinic-and-user-management-consistency).

## Concurrent Patient Registration and Updates

### Concurrency Risk

Concurrent registrations can claim the same identification. Concurrent partial edits can combine into an invalid record, such as when two requests each clear a different contact method (`RF14`, `RF18`).

### Transaction Design

1. Use `READ COMMITTED`. Register with a normal insert. The unique constraint on clinic and identification rejects duplicates without reusing or overwriting a record
2. For an edit, take `FOR UPDATE` if identification is supplied and `FOR NO KEY UPDATE` otherwise. Select that mode before reading the current row. This avoids taking or upgrading to a stronger lock for edits that leave identification alone
3. Validate the complete result under lock. Preserve the patient identifier and clinic. Allow changes to identification, name, birth date, email, and phone. Require at least one nonempty contact method. Preserve phone prefixes and leading zeros as text. Reject duplicate identification on update
4. Apply the supplied fields and commit with the [required contact audit events](#sensitive-data-access-and-audit-consistency)

Patient-only edits need no service, professional, or appointment locks. The same uniqueness constraint covers inserts and updates because a preliminary lookup cannot lock an absent identity.

## Concurrent Clinical Note Creation

### Concurrency Risk

Two requests can both see no note. The note also depends on the appointment's final state and ownership, and must commit with its write event (`RF15`, `RF18`).

### Transaction Design

1. Use `READ COMMITTED`. Derive the acting professional from the authenticated user. Lock the same-clinic appointment with `FOR SHARE` before checking its state
2. Require an `attended` appointment owned by that professional and nonempty note content. Current service or association activation does not affect historical note creation
3. Insert the note and its write event in one transaction. Derive the patient and clinic from the appointment. The note's primary key rejects duplicates without replacing or returning existing content

The shared lock waits for an outcome already in progress and protects the appointment facts. The primary key arbitrates competing note inserts. A separate audit transaction would lose atomicity.

## Sensitive Data Access and Audit Consistency

### Concurrency Risk

A response can expose sensitive content without a persistent read event. Separate write and audit commits can also disagree (`RF18`).

### Transaction Design

- **Read events.** In the authorized operation transaction, record one read per distinct patient contact or clinical note retrieved. Include internal contact reads used to validate patient edits. Empty results and identifier-only queries create no resource events
- **Write events.** Record patient registration, contact assignments including unchanged values, and clinical note creation. Edits to other patient fields only produce read events if they retrieve stored contact data. Keep write responses and write projections limited to identifiers and operation results
- **Attribution.** Derive the actor and clinic from authorized context. Contact events identify the patient. Note events also identify the appointment and derive the patient from it. Store metadata and event time without copying contact or clinical content
- **Commit.** Materialize the result and insert the events before confirming the transaction. Deliver sensitive content only after confirmed commit. Rollback discards domain writes and all events, including internal reads from a rejected edit. An uncertain commit can leave an event without a delivered response
- **Immutability.** Enforce append-only records in PostgreSQL through grants and a statement trigger that rejects updates, deletes, and truncation, even when no rows match (`I6`). Concurrent inserts need no global audit lock. The event timestamp records generation time, independently of commit order and receipt

Application-generated events carry authenticated attribution. The single transaction keeps events and domain work consistent, accepting that failed internal reads leave no separate audit history.

### Audit Record Query

Clinic administrators can read audit metadata for their own clinic (`RF19`). Combine optional user, patient, and date filters. The lower bound is inclusive and the upper bound exclusive. Sort by event time descending, then by event identifier descending. A valid query may return no records.

## Clinic and User Management Consistency

### Concurrency Risk

Separate clinic and administrator commits could leave an incomplete registration. Concurrent registrations can claim the same provider identity. Local role changes can race with authorization, and a successful Keycloak change can outlive a failed SQL transaction (`RF1`, `RF2`, `RF17`, `I5`).

### Transaction Design

1. Authorize the caller before looking up an existing Keycloak identity for registration. Provider lookup is a point-in-time check. Open a `READ COMMITTED` management transaction and recheck authorization under lock
2. Lock users before domain resources. Use `FOR SHARE` for the actor and other eligibility checks, and `FOR NO KEY UPDATE` for a user being edited. If the actor is also the target, acquire the stronger mode once. Check activity and role after locking, and require the current role to match a mapped token role
3. Preserve each user's identity and clinic and each professional's user association. A different identity or clinic requires a new local user. Existing identity uniqueness prevents reusing the same provider identity. Register professional profiles separately for a user with the professional role, with at most one profile per user
4. Apply only requested role and activity changes against the locked current state. Deactivation is local. Bookings and rescheduling destinations require a protected active user with the professional role and a profile. Existing appointments and profiles remain. An inactive source user does not block rescheduling to an eligible destination, cancellation, or outcome registration under their usual permissions
5. For registrations and actual role changes, finish SQL writes and any version increment before synchronizing the application role with Keycloak. Add the new role before removing other mapped domain roles from the application. Preserve credentials, unrelated roles, and account enabled state. Hold the target lock until SQL finishes. Activity-only and unchanged edits need no provider call
6. Disable automatic retries immediately before dispatching a provider mutation. Require both provider confirmation and SQL commit. Roll back SQL when Keycloak fails. Distinguish a confirmed partial provider change from an uncertain outcome. A provider change can persist or arrive late even when SQL rolls back. Resolve divergence manually

Shared locks allow concurrent work by an authorized user and make deactivation wait for protected operations. A token with only the previous role fails the current local role check. Synchronous role updates avoid a background synchronization workflow at the cost of holding SQL resources during a provider request and accepting possible divergence.

### Clinic Registration Endpoint

A platform administrator registers a clinic, its first active administrator, and its initial availability version atomically in PostgreSQL. The administrator must have an existing provider identity. Identity uniqueness rejects duplicates without leaving a partial clinic. Return the new clinic and administrator identifiers after both confirmations.

### Clinic User Registration Endpoint

A clinic administrator registers an active user with an existing provider identity and a clinic role. Derive the clinic from locked authorization. Reject duplicate identities across clinics without disclosing their existing clinic or modifying their association. Return the local user identifier after both confirmations.

## Consistent Concurrent Queries

### Concurrency Risk

Under `READ COMMITTED`, separate statements can see different committed states. An agenda can list a reservation that a later count omits after a cancellation. A moving clock can also split related results (`RF7`, `RF8`, `RF16`, `RF20`, `RF21`).

### Transaction Design

1. Keep clinic, date bounds, filters, and resource restrictions consistent across related results. Patient history includes appointment states and replacement links. Daily agendas cover one professional or the clinic. Count appointments by state and date range in PostgreSQL
2. Use `READ COMMITTED` for one statement that supplies all related facts and `REPEATABLE READ` when several statements need one snapshot. Authorization preparation can establish that snapshot. Audit inserts alone do not change the isolation choice. Protect actor authorization with `FOR SHARE` and read domain resources without agenda locks. If a locking read finds a row changed since the transaction snapshot, abort that attempt
3. When time matters, capture the wall clock once after authorization locks. Use it and the snapshot's clinic time zone across the whole response. A transaction-start timestamp would miss time spent waiting for locks
4. Materialize all results and required audit events before confirming commit. Send one complete response after releasing SQL resources. Discard failed or unconfirmed attempts, including results already read

Clinic administrators, reception, and healthcare professionals may read a patient's complete appointment history within their clinic, including appointments assigned to other professionals and their replacement links (`RF16`).

Reception may read daily agendas for its whole clinic or a selected professional within that clinic. Healthcare professionals may read their own daily agenda through their protected local association (`RF20`). A required calendar date selects the clinic's local day. Include all persisted states and every appointment overlapping that day, including appointments that cross midnight. Exclude the end instant of each appointment. Preserve repeated local times and return an empty agenda for a skipped local date. Sort daily agendas by start time ascending, then appointment identifier ascending.

Clinic administrators may read appointment counts by state within their own clinic (`RF21`). Select an inclusive range of clinic-local calendar dates. Assign each appointment to the local date of its start and group by its persisted state in PostgreSQL. Include a zero count for each state without matching appointments.

Each appointment query uses one SQL statement under `READ COMMITTED` for its related domain facts and resource checks. Materialize the response before commit and send it after commit confirmation.

The mixed isolation policy avoids forcing every query into one statement or holding a transaction snapshot when one statement suffices. Materialization uses memory but releases the connection before transmission. Later commits may change the state after the snapshot. Availability never reserves a slot.

## Transactional Clinic and Permission Context

### Concurrency Risk

A pooled connection can leak clinic context or roles into another request. Broad permissions during identity and resource resolution would bypass the protection those lookups prepare (`I5`, `RF17`).

### Transaction Design

1. Derive the provider identity from the validated token. Open the operation's SQL phase on the shared pool under a restricted base login, with ordinary domain access denied by default
2. Use bounded functions to resolve the actor's user and clinic. For booking and rescheduling, resolve the destination professional's user before taking user locks. For rescheduling, also resolve the original appointment's references. These lookups establish neither permission nor a protected state
3. Lock the actor and required users in order. Verify the actor's identity and clinic match the resolved association. Check current activity, token-role correspondence, and operation permission. Resolve the actor's stable professional association when required. A missing or foreign target fails authorization rather than producing a valid empty result
4. Set the validated actor and clinic and select the database profile from a fixed mapping outside privileged functions. Limit both to this transaction. Complete authorization before handing the scoped client to the operation. Run all parameterized queries and audit inserts through that client. A phase must allow its required locks and writes, even when its business operation is a read
5. End access to the scoped connection when the operation finishes. Transaction-local context and role expire at commit or rollback. Discard a connection with uncertain state

A platform administrator has no clinic and uses the bounded clinic creation function. The base login has no ordinary table privileges, and runtime profiles remain subject to RLS. Use the [restricted functions](identity-security-and-auditing.md#function-ownership) when a lookup or lock needs privileges the caller must not hold directly.

Transaction-local scope avoids manual session cleanup and separate pools per role. The backend remains responsible for token and operation checks. SQL settings delimit the permitted scope, while the authenticated local user supplies audit attribution.

## Transaction and Cache Coordination

### Concurrency Risk

Deleting a cache entry after SQL commit leaves a failure gap. A late producer can also publish older availability after a booking. A cached start can pass without any database write (`I7`, `I8`).

### Transaction Design

- **Writers.** Create one version row per clinic at registration with value zero. Increment it atomically once per transaction that changes an availability input, after domain writes and audit events and before commit. Cover bookings, rescheduling, departures from `reserved`, schedules, blocks, service duration or required specialty changes, association creation or activity changes, and actual role or activity changes for users with a professional profile. Contact, note, and audit-only writes do not advance it. A missing row or failed increment aborts the write. Role synchronization follows the increment when required
- **Prepare.** Resolve the clinic, candidate version, and candidate units in an authorized SQL phase. Confirm it before one Redis lookup outside SQL. Treat missing, unreadable, malformed, and mismatched entries as misses
- **Validate and calculate.** Reauthorize in a separate definitive SQL phase. Read the version, final eligibility, and calculation inputs in one snapshot, even if preparation found no candidates. Accept candidates only if scope, format, and exact version match. Include newly eligible professionals and exclude ineligible ones. Calculate missing or rejected units in that snapshot. A version change triggers calculation without another Redis lookup
- **Respond.** Apply the shared future-start filter to complete daily units, using the clock captured after authorization. Materialize the response and publishable unfiltered units before commit. Failed PostgreSQL validation prevents serving cached data. Redis failure leaves a confirmed PostgreSQL result usable
- **Publish.** After confirmed commit, store calculated units with a finite TTL under their source version. A late older publication has a different key. Allow equivalent concurrent fills without per-key locks and accept duplicate calculation on misses

A definitive snapshot after a booking, cancellation, or rescheduling sees the new version immediately. Requests with an earlier definitive snapshot remain consistent with that snapshot. Earlier keys can remain until expiration or eviction. The version controls freshness and the TTL controls retention.

A clinic-wide version simplifies shared dependencies and eligibility changes but invalidates some unaffected units and adds contention on one row. A dedicated row separates version writes from clinic data. Two SQL phases keep Redis waits outside transactions but retain SQL validation on cache hits. Versioned keys separate concurrent publications without conditional replacement.

## Conflicts, Deadlocks, and Retries

### Concurrency Risk

A failed statement may depend on stale decisions from earlier in the transaction. Retrying an unconfirmed mutation can duplicate it, such as inserting a second schedule block after the first commit's acknowledgement is lost.

### Transaction Design

- **Classify.** Use the transaction stage, SQLSTATE, and constraint name. An explicit rollback or integrity violation returned at commit confirms an abort. A missing commit acknowledgement leaves the result unknown. Business conflicts, authorization failures, timeouts, and connection failures receive no automatic retry
- **Retry.** Retry the whole transaction only for serialization failure (`40001`) or deadlock (`40P01`), with confirmed rollback and safe connection release. Allow at most three attempts, with a random delay of 0-100 ms before each retry. Rebuild context, locks, domain checks, and time references from current data while preserving submitted assignments. Query helpers do not retry independently
- **Bound waits.** Configure independent initial limits of 1 second for pool acquisition, 1 second for a SQL lock, 3 seconds for a SQL statement including lock waits, 500 ms for each Redis batch, and 2 seconds per Keycloak request. Apply SQL limits transaction-locally. Fail Redis batches while disconnected, cancel timed-out work where supported, and discard late results. Fall back to PostgreSQL on lookup failure. A sent publication may still complete
- **Clean up.** Roll back unconfirmed work when the connection is usable and discard provisional results. Retire a connection when its state cannot be established. A lost acknowledgement or a closed connection alone cannot prove rollback
- **Reconcile.** Never replay an indeterminate commit, an already confirmed phase, or a transaction that dispatched a provider-changing request. Report uncertain outcomes and use authorized state inspection and diagnostics for manual reconciliation. There are no idempotency keys or automatic repair. Exclude credentials, tokens, contact data, and note content from diagnostics

An empty inspection can miss work still in progress. A matching record alone cannot identify the request that created it. Preserve uncertainty until there is evidence of the outcome.
