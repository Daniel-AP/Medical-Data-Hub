# Dimensional Model

```mermaid
erDiagram
    DIM_CLINIC ||--o{ FACT_APPOINTMENT : clinic
    DIM_PROFESSIONAL ||--o{ FACT_APPOINTMENT : professional
    DIM_SERVICE ||--o{ FACT_APPOINTMENT : service
    DIM_DATE o|--o{ FACT_APPOINTMENT : creation
    DIM_DATE ||--o{ FACT_APPOINTMENT : scheduled
```

| Table | Key | Other columns |
| --- | --- | --- |
| `dim_clinic` | `clinic_id` | `source_clinic_id`, `clinic_name`, `time_zone` |
| `dim_professional` | `professional_id` | `source_clinic_id`, `source_professional_id`, `specialty_name` |
| `dim_service` | `service_id` | `source_clinic_id`, `source_service_id`, `service_name`, `specialty_name` |
| `dim_date` | `date_id` (YYYYMMDD) | `calendar_date` |
| `fact_appointment` | `clinic_id`, `source_appointment_id` | `professional_id`, `service_id`, `created_date_id`, `scheduled_date_id`, `created_at`, `scheduled_start_at`, `source_previous_appointment_id`, `state`, `version`, `scheduled_month` |

One fact holds the latest valid version of a clinic appointment. Reschedules keep both facts and link the replacement to the original. Clinic keys hash the source ID with SHA-256. Professional and service keys hash the clinic ID and entity ID joined by `:`. SCD Type 1 keeps these keys and overwrites old names, specialties, and time zones. The date keys use the clinic's local dates. Unknown creation dates stay null.

Each table has a Parquet folder under `/warehouse/medical_data_hub_olap/` and a Hive catalog entry. Facts use monthly partitions so period queries can skip other months and updates can replace fewer files. [Schemas and loader](../../infra/analytics/warehouse/load-batch.py), [benchmark](performance-report.md)

## Load and recover

Batch 1 is the historical cut. Apply later batches in order and keep the highest valid version per appointment. Spark checks schemas, counts, required fields, keys, and references. It drops identical copies. Bad rows, missing dimension links, and conflicting rows at the same top version go to `quarantine/<id>/` with a reason.

Stage and check each load before publishing. Rebuild only affected months, keeping other facts in those months. If a fact moves, rebuild both months. `publications/<id>.json` tracks pending and complete months. During publication and recovery, Thrift and Superset stay offline. Retry from the checked files in `staging/<id>/` and reopen queries when publication finishes.

## Indicators

Filter by clinic and scheduled period. Break down by service. Superset shows the last completed load.

| Indicator | Formula |
| --- | --- |
| Appointment count | Count by month and state. Rescheduled is a separate state |
| No-show rate | Absent / (attended + absent) |
| Cancellation rate | Cancelled / (reserved + attended + absent + cancelled) |
| Average lead time | Mean hours from creation to scheduled start. Skip rescheduled rows and unknown creation times. Replacements use their own creation time |

A zero denominator returns no value. These measures cover demand and outcomes. Occupancy needs schedule capacity. [Spark SQL](../../infra/analytics/warehouse/appointment-indicators.sql)
