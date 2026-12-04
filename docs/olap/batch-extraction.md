# Batch Extraction

## Cut and batches

The [reader](../../infra/analytics/extraction/read-source-batch.ts) uses one read-only PostgreSQL `REPEATABLE READ` transaction for all five tables. Batch 1 includes every visible appointment. Later batches send new IDs and higher versions for each `(clinic_id, appointment_id)`, plus full dimension snapshots. Equal versions are skipped. Late commits appear in the next cut. Tied timestamps do not affect selection.

The [extractor](../../infra/analytics/extraction/extract-source-batch.ts) writes to `.staging/` and checks schemas, row counts, SHA-256 digests, and the version map. A directory rename publishes `batches/<id>/`. Only then does it write `checkpoints/<id>`.

| Published file | Contents |
| --- | --- |
| One Parquet file per [source table](source-contract.md) | Same columns, including empty tables. IDs and states are strings, times are UTC to milliseconds, and versions are 64-bit integers |
| `manifest.json` | Batch ID, previous ID, source snapshot, status, file schemas, row counts, and digests |
| `appointment-versions.json` | All appointment keys and versions as decimal strings to preserve BIGINT precision |

Keep published batches for replay. Spark reads them from `/raw/batches/`. The warehouse tracks applied batches separately.

## Retry

Rerun the [extraction command](../../README.md#run). Before publication, retry from the last checkpoint. After publication, the extractor checks the saved batch and adds the missing checkpoint without reading the source again.

For a separate database, set the reader password with `\password medical_data_hub_olap_reader` in `psql`. Set `OLAP_READER_URL` and `RAW_BATCH_DIRECTORY` for a direct run with `node infra/analytics/extraction/extract-source-batch.ts`.
