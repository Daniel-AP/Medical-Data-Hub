import json
import shutil
from datetime import datetime, timedelta, timezone
from pathlib import Path

from pyspark.sql import SparkSession


spark = SparkSession.builder.appName("warehouse-fixture").getOrCreate()
fixturePath = Path("/fixtures")
clinicId = "00000000-0000-0000-0000-000000000001"
otherClinicId = "00000000-0000-0000-0000-000000000008"
professionalId = "00000000-0000-0000-0000-000000000002"
serviceId = "00000000-0000-0000-0000-000000000003"
rescheduleServiceId = "00000000-0000-0000-0000-000000000009"
specialtyId = "00000000-0000-0000-0000-000000000004"
appointmentId = "00000000-0000-0000-0000-000000000005"
invalidId = "00000000-0000-0000-0000-000000000006"
unchangedId = "00000000-0000-0000-0000-000000000007"
createdAt = datetime(2026, 5, 1, 4, tzinfo=timezone.utc)
startAt = datetime(2026, 5, 2, 5, tzinfo=timezone.utc)
endAt = datetime(2026, 5, 2, 5, 30, tzinfo=timezone.utc)
appointment = (clinicId, appointmentId, professionalId, serviceId, createdAt, startAt, endAt, "attended", None, 1)
invalid = (clinicId, invalidId, professionalId, serviceId, createdAt, endAt, startAt, "reserved", None, 1)
unchanged = (clinicId, unchangedId, professionalId, serviceId, createdAt, startAt, endAt, "reserved", None, 2)
stale = (clinicId, unchangedId, professionalId, serviceId, createdAt, startAt, endAt, "cancelled", None, 1)
movedStart = datetime(2026, 6, 2, 5, tzinfo=timezone.utc)
movedEnd = datetime(2026, 6, 2, 5, 30, tzinfo=timezone.utc)
moved = (clinicId, appointmentId, professionalId, serviceId, createdAt, movedStart, movedEnd, "cancelled", None, 2)
attended = (clinicId, "00000000-0000-0000-0000-000000000010", professionalId, serviceId, None, startAt, endAt, "attended", None, 1)
absent = (clinicId, "00000000-0000-0000-0000-000000000011", professionalId, serviceId, startAt-timedelta(hours=8), startAt, endAt, "absent", None, 1)
rescheduled = (clinicId, "00000000-0000-0000-0000-000000000012", professionalId, rescheduleServiceId, createdAt, startAt, endAt, "rescheduled", None, 2)
other = (otherClinicId, "00000000-0000-0000-0000-000000000013", professionalId, serviceId, createdAt, startAt, endAt, "attended", None, 1)

services = [
	(clinicId, serviceId, specialtyId, "Test Service", 30),
	(clinicId, rescheduleServiceId, specialtyId, "Reschedule Service", 30),
	(otherClinicId, serviceId, specialtyId, "Other Service", 30),
]

tables = {
	"appointments": (
		[appointment, appointment, invalid, unchanged, attended, absent, rescheduled, other],
		"clinic_id STRING, appointment_id STRING, professional_id STRING, service_id STRING, "
		"created_at TIMESTAMP, start_at TIMESTAMP, end_at TIMESTAMP, state STRING, "
		"previous_appointment_id STRING, version BIGINT",
	),
	"clinics": ([(clinicId, "Test Clinic", "America/Costa_Rica"), (otherClinicId, "Other Clinic", "America/Costa_Rica")],
		"clinic_id STRING, name STRING, time_zone STRING"),
	"professionals": ([(clinicId, professionalId, specialtyId), (otherClinicId, professionalId, specialtyId)],
		"clinic_id STRING, professional_id STRING, specialty_id STRING"),
	"services": (services, "clinic_id STRING, service_id STRING, specialty_id STRING, name STRING, duration_minutes INT"),
	"specialties": ([(clinicId, specialtyId, "Test Specialty"), (otherClinicId, specialtyId, "Test Specialty")],
		"clinic_id STRING, specialty_id STRING, name STRING"),
}

def writeBatch(batchId, sourceTables):

	batchPath = fixturePath/"batches"/str(batchId)
	for table, (rows, schema) in sourceTables.items():

		partsPath = batchPath/table
		spark.createDataFrame(rows, schema).coalesce(1).write.parquet(str(partsPath))
		next(partsPath.glob("*.parquet")).rename(batchPath/f"{table}.parquet")
		shutil.rmtree(partsPath)

	(batchPath/"manifest.json").write_text(json.dumps({
		"batchId": batchId,
		"previousBatchId": batchId-1 or None,
		"status": "complete",
		"files": [{"table": table, "rowCount": len(rows)} for table, (rows, _) in sourceTables.items()],
	}), encoding="utf-8")
	checkpointPath = fixturePath/"checkpoints"
	checkpointPath.mkdir(exist_ok=True)
	(checkpointPath/str(batchId)).touch()


try:

	writeBatch(1, tables)
	writeBatch(2, tables | {
		"appointments": ([moved, stale], tables["appointments"][1]),
		"services": ([(clinicId, serviceId, specialtyId, "Updated Service", 30), *services[1:]], tables["services"][1]),
	})

finally:
	spark.stop()
