# Multi-tenancy

The comparison assumes one PostgreSQL instance. All three strategies share its CPU, memory, and storage. Future OLAP copies must preserve clinic ownership and enforce their own access rules.

## Database per Clinic

### Data Isolation

A connection is bound to one database. Separate credentials can enforce that boundary, provided the application selects the database from the authenticated clinic.

### Implementation Complexity

Provision a database, migrate it, and configure its permissions for each clinic. Database creation cannot share a transaction with the rest of provisioning, so incomplete setups need cleanup or retry.

### Operations and Maintenance

Track migrations for each database. Logical backups can target one clinic. Server maintenance and physical recovery still affect the instance.

### Resource Usage and Performance

Each database has its own tables, indexes, and catalogs. Connections cannot move between databases, so idle pools consume shared capacity. Smaller indexes may help individual queries. Compare plans and measurements before drawing performance conclusions.

### Implications for OLAP

Extract from each database and track progress separately. Preserve the source clinic so independent identifiers remain distinguishable in the combined store.

## Schema per Clinic

### Data Isolation

Each clinic has separate tables in one database. Schema and table grants enforce the boundary when the application uses the correct restricted profile. Broad grants would let a wrongly routed query reach another clinic.

### Implementation Complexity

Create each clinic's tables, constraints, indexes, and grants together in one transaction. Route shared domain queries to the authenticated clinic's schema.

### Operations and Maintenance

Track migrations for each schema. Logical exports can target a schema. Server maintenance and physical recovery still affect the instance.

### Resource Usage and Performance

Connections can serve different schemas when permissions allow it. Each schema still duplicates table and index structures. Compare query plans against equivalent shared-table indexes.

### Implications for OLAP

Extract from multiple schemas through one connection. Track the participating schemas and their migration state, and preserve the clinic of origin.

## Shared Tables with Row-Level Security

### Data Isolation

PostgreSQL RLS filters existing rows and checks inserted or updated rows against the authorized `clinic_id`. Deny access without valid transaction-local context. Run application queries under restricted roles subject to RLS. Use composite foreign keys to prevent cross-clinic references.

### Implementation Complexity

Reuse tables and policies across clinics. Register a clinic by inserting its initial records. Each protected operation must establish context on the same connection as its queries, including reads.

### Operations and Maintenance

Apply structural changes once. Restoring one clinic requires selecting its related rows instead of restoring a database or schema.

### Resource Usage and Performance

Shared tables avoid duplicate structures. Indexes cover all clinics, and policy evaluation and transaction preparation add work. Measure queries under the actual restricted profiles.

### Implications for OLAP

Extract from one source using the existing `clinic_id`. Cross-clinic extraction requires an explicitly authorized scope.

## Selected Strategy

Use shared tables with PostgreSQL RLS and a `clinic_id` discriminator. See the [row-level security policies](identity-security-and-auditing.md#row-level-security-policies).

### Data Isolation

Accept shared storage in exchange for database-enforced row isolation. Derive the clinic from the authenticated user and use clinic-scoped references. Test foreign identifiers, manipulated clinic parameters, and context leakage across pooled connections (`I5`).

### Implementation Complexity

One schema and reusable policies simplify clinic registration. The tradeoff is that every protected operation needs a correctly scoped transaction.

### Operations and Maintenance

Centralize migrations and accept more work to recover one clinic's rows.

### Resource Usage and Performance

Maintain fewer structures and validate shared-index and policy costs with execution plans. The comparison establishes no measured performance winner.

### Implications for OLAP

Keep a common source and explicit clinic ownership. Authorize access to the analytical store independently.
