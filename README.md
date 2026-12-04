# Medical Data Hub

## Run

Use Node.js 24 and Docker Compose. Copy `.env.example` to `.env` and set `OLAP_READER_PASSWORD`, `HIVE_METASTORE_DB_PASSWORD`, `SUPERSET_SECRET_KEY`, and `SUPERSET_EVALUATOR_PASSWORD`.

```sh
docker compose up --build -d --wait
docker compose run --rm extract-source-batch
node infra/analytics/warehouse/load-historical-batch.ts
docker compose exec airflow airflow dags unpause medical_data_hub_olap
docker compose exec airflow airflow dags trigger medical_data_hub_olap
```

Open [Superset](http://127.0.0.1:8088) as `evaluator` with `SUPERSET_EVALUATOR_PASSWORD`. Stop with `docker compose down`.

[Setup and access](docs/olap/analytical-environment.md), [tests](docs/olap/verification.md), [benchmark](docs/olap/performance-report.md), [Phase 1 design](docs/design.md), [AI usage](docs/ai-usage.md)
