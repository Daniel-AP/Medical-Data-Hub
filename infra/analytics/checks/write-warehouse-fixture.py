import json
import shutil
from datetime import datetime, timezone
from pathlib import Path

from pyspark.sql import SparkSession


spark = SparkSession.builder.appName("warehouse-fixture").getOrCreate()
batchPath = Path("/fixtures/batches/1")
clinicId = "00000000-0000-0000-0000-000000000001"
professionalId = "00000000-0000-0000-0000-000000000002"
serviceId = "00000000-0000-0000-0000-000000000003"
specialtyId = "00000000-0000-0000-0000-000000000004"
appointmentId = "00000000-0000-0000-0000-000000000005"
invalidId = "00000000-0000-0000-0000-000000000006"
createdAt = datetime(2026, 5, 1, 4, tzinfo=timezone.utc)
startAt = datetime(2026, 5, 2, 5, tzinfo=timezone.utc)
endAt = datetime(2026, 5, 2, 5, 30, tzinfo=timezone.utc)
appointment = (clinicId, appointmentId, professionalId, serviceId, createdAt, startAt, endAt, "attended", None, 1)
invalid = (clinicId, invalidId, professionalId, serviceId, createdAt, endAt, startAt, "reserved", None, 1)

tables = {
	"appointments": (
		[appointment, appointment, invalid],
		"clinic_id STRING, appointment_id STRING, professional_id STRING, service_id STRING, "
		"created_at TIMESTAMP, start_at TIMESTAMP, end_at TIMESTAMP, state STRING, "
		"previous_appointment_id STRING, version BIGINT",
	),
	"clinics": ([(clinicId, "Test Clinic", "America/Costa_Rica")], "clinic_id STRING, name STRING, time_zone STRING"),
	"professionals": ([(clinicId, professionalId, specialtyId)], "clinic_id STRING, professional_id STRING, specialty_id STRING"),
	"services": ([(clinicId, serviceId, specialtyId, "Test Service", 30)], "clinic_id STRING, service_id STRING, specialty_id STRING, name STRING, duration_minutes INT"),
	"specialties": ([(clinicId, specialtyId, "Test Specialty")], "clinic_id STRING, specialty_id STRING, name STRING"),
}

try:
	for table, (rows, schema) in tables.items():

		partsPath = batchPath/table
		spark.createDataFrame(rows, schema).coalesce(1).write.parquet(str(partsPath))
		next(partsPath.glob("*.parquet")).rename(batchPath/f"{table}.parquet")
		shutil.rmtree(partsPath)

	(batchPath/"manifest.json").write_text(json.dumps({
		"batchId": 1,
		"previousBatchId": None,
		"status": "complete",
		"files": [{"table": table, "rowCount": len(rows)} for table, (rows, _) in tables.items()],
	}), encoding="utf-8")
	checkpointPath = Path("/fixtures/checkpoints")
	checkpointPath.mkdir()
	(checkpointPath/"1").touch()
finally:
	spark.stop()
