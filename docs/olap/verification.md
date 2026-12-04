# OLAP Verification

```sh
npm ci
node infra/analytics/checks/verify-catalog.ts
node infra/analytics/checks/verify-warehouse.ts --source
node infra/analytics/checks/verify-warehouse.ts
node infra/analytics/checks/verify-warehouse.ts --api
npm run test:all
```

Tests use separate Compose projects. [Control fixture](../../infra/analytics/checks/write-warehouse-fixture.py) has three clinics, multiple specialties, professionals and months, all states, a linked reschedule, a duplicate, an old version, and an invalid row. [Performance fixture and commands](performance-report.md)

| Check | Requirements | Test setup | Expected and observed |
| --- | --- | --- | --- |
| CA1 | E2-7, E2-11 | [Clean stack and restart](../../infra/analytics/checks/verify-api-warehouse.ts) | A new Spark session and the dashboard returned the same data after restarting Hive, Spark, and Superset |
| CA2 | E2-1, E2-4, E2-6, E2-8 | [Booking and cancellation](../../infra/analytics/checks/verify-api-warehouse.ts#L148), [rescheduling](../../infra/analytics/checks/verify-api-warehouse.ts#L151) | The first case checks the booked and cancelled fact. The separate rescheduling case checks both linked facts |
| CA3 | E2-5, E2-8, E2-9 | [Repeat batch 1 with duplicates](../../infra/analytics/checks/verify-warehouse.ts) | All facts and four indicators matched before and after repeating batch 1 |
| CA4 | E2-2, E2-3, E2-6, E2-8 | [Concurrent source changes](../../infra/analytics/checks/verify-source-batch.ts), [source retry](../../infra/analytics/checks/verify-batch-publication.ts), [scheduled run and interrupted publish](../../infra/analytics/checks/verify-warehouse.ts) | Late commits reached the next cut. An incomplete write stayed hidden. The scheduled run blocked queries until its retry finished. Other facts survived |
| CA5 | E2-5, E2-8 | [Invalid row and old version](../../infra/analytics/checks/verify-warehouse.ts) | The invalid row kept its rejection reason. The old version was ignored |
| CA6 | E2-9 | [Four charts](../../infra/analytics/checks/verify-superset.py), [API refresh](../../infra/analytics/checks/verify-api-warehouse.ts) | Chart totals matched the control. Empty periods had no rows. Undefined rates had no value. API changes appeared after publication |
| CA7 | E2-10 | [Two clinic accounts](../../infra/analytics/checks/verify-superset.py) | Charts, dataset queries, changed filters, and cache stayed within each clinic. The other dashboard, SQL Lab, and dataset edits were denied |
| CA8 | E2-12 | [OLTP regression runner](../../scripts/test-all.ts), [benchmark](performance-report.md) | All 309 OLTP tests passed. Both query variants returned equal counts |

[Source schema](source-contract.md), [batch rules](batch-extraction.md), [model and recovery](dimensional-model.md), [setup](analytical-environment.md)

## Run logs

The control test makes the last 03:00 Costa Rica slot due in a disposable Airflow database. The scheduler creates the run from the project DAG.

```text
Batch 1 repeat preserved the facts and all four indicators
Airflow scheduler completed scheduled__2026-12-03T09:00:00+00:00
Historical load, Airflow publication retry, and monthly replay verified
Superset indicators, cache, freshness, and clinic isolation verified
API booking and cancellation reached the warehouse
API rescheduling preserved both linked warehouse facts
Hive, Spark and Superset retained the facts and dashboard after restart
```

Earlier source and OLTP runs:

```text
carries late commits into the incremental batch and reads dimensions at the same cut
an interrupted Parquet write stays unpublished and a retry recovers the changes
a retry adopts a published batch before opening another source snapshot
Tests  55 passed (55)
Tests  49 passed (49)
Tests  194 passed (194)
Tests  11 passed (11)
```
