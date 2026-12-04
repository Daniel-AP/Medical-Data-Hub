import json
import shutil


schemas = {
	"appointments": (
		"clinic_id STRING, appointment_id STRING, professional_id STRING, service_id STRING, "
		"created_at TIMESTAMP, start_at TIMESTAMP, end_at TIMESTAMP, state STRING, "
		"previous_appointment_id STRING, version BIGINT"
	),
	"clinics": "clinic_id STRING, name STRING, time_zone STRING",
	"professionals": "clinic_id STRING, professional_id STRING, specialty_id STRING",
	"services": "clinic_id STRING, service_id STRING, specialty_id STRING, name STRING, duration_minutes INT",
	"specialties": "clinic_id STRING, specialty_id STRING, name STRING",
}


def writeBatch(spark, root, batchId, tables):

	batchPath = root/"batches"/str(batchId)
	for table, rows in tables.items():

		partsPath = batchPath/table
		spark.createDataFrame(rows, schemas[table]).coalesce(1).write.parquet(str(partsPath))
		next(partsPath.glob("*.parquet")).rename(batchPath/f"{table}.parquet")
		shutil.rmtree(partsPath)

	(batchPath/"manifest.json").write_text(json.dumps({
		"batchId": batchId,
		"previousBatchId": batchId-1 or None,
		"status": "complete",
		"files": [{"table": table, "rowCount": len(rows)} for table, rows in tables.items()],
	}), encoding="utf-8")
	checkpointPath = root/"checkpoints"
	checkpointPath.mkdir(exist_ok=True)
	(checkpointPath/str(batchId)).touch()
