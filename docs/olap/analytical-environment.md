# Analytical Environment

## Run

Follow the [quickstart](../../README.md#run). Startup migrates and seeds the database, sets the reader password, and imports the Superset dashboard, datasets, charts, and access rules. [Tests and fixtures](verification.md)

| Local service | Port | Sign-in |
| --- | --- | --- |
| API | 3000 | Keycloak |
| Keycloak | 8080 | Development realm |
| Airflow | 8081 | `admin`. Read `/opt/airflow/simple_auth_manager_passwords.json.generated` in the container |
| Superset | 8088 | `evaluator` with `SUPERSET_EVALUATOR_PASSWORD` |

All listed ports bind to `127.0.0.1`. Use `docker compose down --volumes` to delete test data.

## Airflow

The [DAG](../../infra/analytics/airflow/dags/medical-data-hub-olap.py) runs extract, prepare, validate, and publish in order at 03:00 Costa Rica time. It allows one active run and one retry after a minute. Logs show batch, status, times, and rows read, valid, rejected, and applied.

For a monthly replay, trigger the DAG with `{"scheduled_month":"2026-05"}`. Fix the cause of a failed publish and retry. [Recovery steps](dimensional-model.md#load-and-recover)

## Access

`SUPERSET_CLINIC_ACCOUNTS` takes a JSON array with `username`, `clinicId`, and `password` per account. Seeded clinic IDs are `00000000-0000-0000-0000-000000000001`, `00000000-0000-0000-0000-000000000002`, and `00000000-0000-0000-0000-000000000003`. For an existing database, use its clinic IDs.

Row-level security limits both datasets to the clinic's own rows. Dataset, rule, and connection edits, SQL Lab, and direct warehouse access are for the evaluator. Only Airflow uses the Docker socket. Chart cache is per user and expires in 60 seconds.

## Architecture

```mermaid
flowchart LR
    Airflow --> Extractor
    Airflow --> Spark[PySpark]
    OLTP[(OLTP PostgreSQL)] --> Extractor --> Raw[(Raw Parquet)] --> Spark
    Spark --> Warehouse[(Warehouse Parquet)] --> Thrift[Spark Thrift Server] --> Superset
    Spark --> Hive[Hive Metastore] --> Metadata[(Metastore PostgreSQL)]
    Hive --> Thrift
```

| Service | Version | Storage or port |
| --- | --- | --- |
| OLTP PostgreSQL | 18.6 | `postgres-data` |
| Extractor | Node.js 24 | `analytics-raw` |
| Spark and Thrift | 4.0.5, `local[2]` | `analytics-warehouse`, internal port 10000 |
| Hive Metastore | 4.0.1, pgJDBC 42.7.14 | Internal port 9083, PostgreSQL 18.6 in `hive-postgres-data` |
| Superset | 6.1.0, PyHive 0.7.0 | `superset-data` |
| Airflow | 3.4.0 | `airflow-data` |

PySpark, Thrift, and Hive share `/warehouse`. Superset queries Spark through Thrift. [Compose](../../compose.yaml), [machine resources](performance-report.md#environment-and-data)
