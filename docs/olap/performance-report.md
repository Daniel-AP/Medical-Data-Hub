# Spark Partition Pruning

## Environment and data

Spark 4.0.5 (`local[2]`) on Docker Desktop 29.7.2 with Windows and WSL2. Intel Core i7-1255U, 12 logical CPUs, 7.60 GiB for Docker.

The [generator](../../infra/analytics/checks/write-performance-fixture.py) used 100,000 appointments (seed 42), three clinics, and 12 months in 2026. This gives each month about 8,333 rows for comparing a full scan with a one-month scan.

## Results

Both queries counted May appointments by state. The second added `scheduled_month = DATE '2026-05-01'`. Each query had one warm-up and three timed runs in alternating order. Times include planning and fetching rows.

| Query | Run 1 (ms) | Run 2 (ms) | Run 3 (ms) | Median (ms) | Range (ms) | Candidate files | Candidate bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline | 1060.18 | 1680.07 | 1830.21 | 1680.07 | 1060.18 to 1830.21 | 24 | 1,306,575 |
| Partition pruning | 931.02 | 1017.63 | 1269.28 | 1017.63 | 931.02 to 1269.28 | 2 | 108,929 |

Every run returned 1,676 absent, 1,647 attended, 1,649 cancelled, 1,683 rescheduled, and 1,678 reserved appointments.

Spark plans show which paths each query reads.

```text
Baseline
Location: CatalogFileIndex [file:/warehouse/medical_data_hub_olap/fact_appointment]

Partition pruning
Location: InMemoryFileIndex [file:/warehouse/medical_data_hub_olap/fact_appointment/scheduled_month=2026-05-01]
PartitionFilters: [isnotnull(scheduled_month#13), (scheduled_month#13 = 2026-05-01)]
```

## Interpretation

Spark skipped 22 files and the median fell 39.4%. Candidate bytes are file sizes. Cache and column selection affect actual reads. The timing ranges overlap, and the three warm runs used one machine.

## Reproduce

Run from the repository root with the [local settings](analytical-environment.md).

```sh
(
  export COMPOSE_PROJECT_NAME=mdh-pruning
  export COMPOSE_FILE=docker-compose.analytics.yml
  docker compose run --rm -T -v mdh-pruning_analytics-raw:/fixtures -v "$PWD/infra/analytics/checks:/opt/analytics/checks:ro" spark-job /opt/analytics/checks/write-performance-fixture.py --appointments 100000 --seed 42
  docker compose run --rm -T spark-job /opt/analytics/warehouse/load-batch.py historical prepare
  docker compose run --rm -T spark-job /opt/analytics/warehouse/load-batch.py historical validate
  docker compose run --rm -T --entrypoint python3 spark-job /opt/analytics/warehouse/publication.py begin 1
  docker compose run --rm -T spark-job /opt/analytics/warehouse/load-batch.py historical publish
  docker compose run --rm -T -v "$PWD/infra/analytics/checks:/opt/analytics/checks:ro" spark-job /opt/analytics/checks/measure-partition-pruning.py
  docker compose down --volumes --rmi local
)
```

The [measurement job](../../infra/analytics/checks/measure-partition-pruning.py) prints the full Spark plans, counts, and times.
