# OLTP Design

## Tech Stack

- TypeScript and Express serve the REST API
- PostgreSQL is the source of truth. Prisma defines the data model and manages migrations
- Keycloak manages identity and credentials
- Redis caches availability
- Docker Compose orchestrates services and networking

## Design Topics

1. [Business Rules](oltp/business-rules.md)
2. [Data Model](oltp/data-model.md)
3. [Multi-tenancy](oltp/multi-tenancy.md)
4. [Transactions and Concurrency](oltp/transactions-and-concurrency.md)
5. [Identity, Security, and Auditing](oltp/identity-security-and-auditing.md)
6. [Availability and Caching](oltp/availability-and-caching.md)


# OLAP design

## Technical decisions

1. [Analytical Environment](olap/analytical-environment.md)
2. [Batch Extraction Policy](olap/batch-extraction.md)
3. [Dimensional Model](olap/dimensional-model.md)
4. [Source Contract](olap/source-contract.md)
