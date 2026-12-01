# Batch Extraction

## Source cut

The [source reader](../../infra/analytics/extraction/read-source-batch.ts) opens one read-only PostgreSQL `REPEATABLE READ` transaction per extraction. The transaction's snapshot defines the cut for appointments and all four dimensions. The historical batch contains every visible appointment, including those with an unknown `created_at`.

Each incremental run scans the visible appointments. A missing `(clinic_id, appointment_id)` in the previous successful cut identifies a new appointment. A greater `version` for the same key identifies a change. Equal versions are omitted. A transaction that commits after the snapshot becomes visible at a later cut, even if `created_at` predates the earlier cut or matches another appointment's timestamp. Each batch contains the full dimension snapshots. The PostgreSQL snapshot string records the cut in the manifest. The complete map of appointment versions drives the next comparison.

## Published batches

The [extractor](../../infra/analytics/extraction/extract-source-batch.ts) writes to `.staging/` on the same filesystem as `batches/`. It verifies each Parquet file against the manifest's schema, row count, and SHA-256 digest, and verifies the complete appointment version map. An atomic directory rename publishes the validated batch under `batches/<batch-id>/`. Complete batches are retained for replay. The extractor then creates `checkpoints/<batch-id>`. The highest marker identifies the latest successful extraction checkpoint.

Each published directory contains `appointments.parquet`, `clinics.parquet`, `professionals.parquet`, `services.parquet`, and `specialties.parquet`. They use the columns and nullability in the [source contract](source-contract.md). IDs and appointment states are UTF-8 strings. Appointment timestamps represent UTC instants at millisecond precision, and `version` is a signed 64-bit integer. Empty datasets retain their schema.

`manifest.json` contains the batch ID, previous batch ID, PostgreSQL snapshot, completion status, schema and row count for each file, and file digests. `appointment-versions.json` stores the complete cut as pairs of appointment keys and decimal version strings. The strings preserve the full range of PostgreSQL `BIGINT`. Warehouse application keeps its own state.

## Run and recover

Use the reader credentials provisioned according to the [source contract](source-contract.md). Supply `OLAP_READER_URL` through the environment. With the OLTP PostgreSQL service running in the combined Compose project, run the extractor with the same project settings used to start it.

```sh
docker compose -f docker-compose.yml -f docker-compose.analytics.yml --profile jobs run --rm extract-source-batch
```

For a local run, install the locked npm dependencies, set `RAW_BATCH_DIRECTORY` to a persistent directory, and run the same entry point.

```sh
node infra/analytics/extraction/extract-source-batch.ts
```

Spark jobs mount the raw volume read-only at `/raw`. Select a batch under `/raw/batches/` and open each table by its own file path, such as `/raw/batches/1/appointments.parquet`. The job can use `manifest.json` for the list of tables and expected row counts.

Rerun the same command after an interruption. Files left in `.staging/` are outside the published path. If the interruption occurred before publication, the extractor reads from the last checkpoint and attempts publication again. If a batch was already published, the extractor verifies it and creates its checkpoint marker without rereading PostgreSQL. Staging directories left by stopped extractors can be removed after confirming that their writers are no longer running.
