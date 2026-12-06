# Identity, Security, and Auditing

## Delegated Authentication and Token Validation

### Keycloak Access

Configure a versioned realm and application client for the four domain roles. Delegate login, credentials, and token issuance to Keycloak. Keep provider credentials on the backend. Administrative access is limited to finding existing accounts and updating their application role assignments.

### Token Checks

Validate access token signature, expiration, issuer, and audience locally using the realm's public keys. Cache keys with rotation support. Map token roles to domain permissions and check current local role, activity, and clinic (`RF17`). A missing or invalid token fails authentication. A valid token with insufficient permission fails authorization. If required provider keys are unavailable, fail the request as temporarily unavailable.

Local validation avoids a provider call on each request. Use short-lived tokens and accept that an issued token can survive provider logout until expiration. Local authorization still applies. The design has no local denylist or back-channel logout tracking.

### Logout

Use Keycloak RP-Initiated Logout for the current session. A valid access token authenticates the request. Verify the ID token's signature and issuer, match its audience and authorized party to the client, and match its subject and session to the access token. An expired ID token can serve as a logout hint.

The client opens the provider URL to finish logout and discards its tokens. The closed session cannot refresh them. Other sessions remain active, and requests that already passed validation can finish.

## PostgreSQL Roles and Restricted Functions

### Database Roles

Use one operating profile per domain role and a restricted base login that cannot inherit their privileges. The four profiles keep role permissions separate at the cost of maintaining distinct grants. The platform profile can invoke clinic creation and has no general domain-table access.

### Function Ownership

Give identity lookup, metadata lookup, locking, and clinic creation separate `NOLOGIN` owners with only the permissions needed for that responsibility. Use bounded `SECURITY DEFINER` functions with qualified references and a trusted search path. Revoke default `PUBLIC` execution and grant it to designated callers. The functions participate in the caller's transaction. Callers never become owner roles.

- **Identity lookup.** Resolve local user and clinic identifiers from the authenticated provider identity before clinic context exists. Include inactive and platform users for later authorization
- **Metadata lookup.** Resolve only an actor's professional identifier, a professional's user identifier, or an appointment's resource references. Derive scope from the actor's clinic. Keep contact and clinical note content inaccessible
- **User locking.** Lock the actor or a same-clinic user and return identifiers, role, and activity. Platform users can lock only their own row. Keep authorization in the transaction protocol
- **Service and professional locking.** Allow reception to take `FOR SHARE` on a same-clinic service or `FOR NO KEY UPDATE` on a same-clinic professional. Healthcare professionals may take the latter lock on their own profile. Return only scope and eligibility metadata. Clinic administrators can lock directly
- **Clinic creation.** Allow only the platform profile to invoke the creation function. Scope the owner's writes to the generated clinic and first active administrator, with availability version zero. That scope ends on function exit. Return only the created identifiers

The locking owner has only the column grants needed to lock users, services, and professionals. Its RLS policies permit locking reads and reject actual writes, including unchanged assignments. Separate owners and preparatory policies preserve these bounded paths without broadening ordinary RLS.

### Table and Function Permissions

The matrix summarizes database grants. RLS narrows rows and application authorization narrows operations.

| Table | Clinic administrator | Reception | Healthcare professional |
| --- | --- | --- | --- |
| `clinics` | Read | Read | Read |
| `users` | Read, insert, update | Read | Read |
| `specialties` | Read, insert | None | None |
| `professionals`, `services`, `professional_services` | Read, insert, update | Read | Read |
| `professional_schedules` | Read, insert, update, delete | Read | Read, insert, update, delete |
| `professional_blocks` | Read, insert | Read | Read, insert |
| `patients` | Read, insert, update | Read, insert, update | Read |
| `appointments` | Read, insert, update | Read, insert, update | Read, update |
| `clinical_notes` | None | None | Read, insert |
| `audit_records` | Read, insert | Insert | Insert |
| `clinic_availability_versions` | Read, update | Read, update | Read, update |

- Limit clinic reads to the identifier and time zone. Limit reception and professional user reads to the user and clinic identifiers, role, and activity
- Allow updates only to user role and activity, professional specialty, service name, duration, specialty and activity, association activity, schedule weekday and bounds, patient identification, name, birth date and contact, appointment state and cancellation metadata, and availability version
- Restrict professional appointment updates to state through the authorized outcome operation. Keep identifiers, ownership, appointment timing, and replacement links immutable
- Grant the base login execution on preparatory lookup and user-locking functions. Grant reception execution on its service and professional locking functions, healthcare professionals execution on their own-profile locking function, and platform administrators execution on clinic creation

## Row-Level Security Policies

### Clinic Policies

Require valid transaction-local actor and clinic identifiers. Match every existing or proposed clinic row to that clinic. Missing or empty context yields no access, and malformed identifiers fail. Platform and preparatory access is limited to the dedicated functions and owner policies.

Composite foreign keys prevent cross-clinic references independently of row visibility. Application checks enforce current authorization and business rules within the rows the database permits.

### Professional Policies

All clinic profiles may read their clinic's schedules and blocks. Clinic administrators may write within the clinic using the granted operations. Healthcare professionals may write schedules and blocks only for the profile associated with their user. A missing profile grants no write scope.

Only healthcare professionals may read or insert notes for their own appointments. Inserts also require an attended appointment. Notes cannot be overwritten or deleted. Sensitive content uses the [shared audit transaction](transactions-and-concurrency.md#sensitive-data-access-and-audit-consistency).

### Other Policies

Only clinic administrators may read audit metadata in their clinic. All clinic profiles may insert patient-contact events for their own actor and clinic. Only healthcare professionals may insert note events, and the existing note's appointment must match their professional profile, clinic, and event patient.

Audit inserts provide actor, clinic, patient, resource, optional appointment, and action. PostgreSQL supplies the event identifier and timestamp. Insert-only profiles do not retrieve the inserted row. The engine rejects mutation of committed events.
