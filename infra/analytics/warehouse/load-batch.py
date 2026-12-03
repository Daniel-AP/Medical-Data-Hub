import argparse
import json
import shutil
from datetime import datetime, timezone
from pathlib import Path
from publication import completedBatchIds, parseBatchId, rawPath, readPublication, stageDirectory, warehouseName, warehousePath, writePublication
from pyspark.sql import SparkSession, Window, functions as sql
from pyspark.sql.types import StructType


sourceSchemas = {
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
warehouseSchemas = {
	"dim_clinic": "clinic_id STRING, source_clinic_id STRING, clinic_name STRING, time_zone STRING",
	"dim_professional": "professional_id STRING, source_clinic_id STRING, source_professional_id STRING, specialty_name STRING",
	"dim_service": "service_id STRING, source_clinic_id STRING, source_service_id STRING, service_name STRING, specialty_name STRING",
	"dim_date": "date_id INT, calendar_date DATE",
	"fact_appointment": (
		"clinic_id STRING, source_appointment_id STRING, professional_id STRING, service_id STRING, "
		"source_previous_appointment_id STRING, created_date_id INT, scheduled_date_id INT, "
		"created_at TIMESTAMP, scheduled_start_at TIMESTAMP, state STRING, version BIGINT, scheduled_month DATE"
	),
}
dimensionKeys = {
	"clinics": ["clinic_id"],
	"professionals": ["clinic_id", "professional_id"],
	"services": ["clinic_id", "service_id"],
	"specialties": ["clinic_id", "specialty_id"],
}


warehouseDimensionKeys = {"dim_clinic": "clinic_id", "dim_professional": "professional_id", "dim_service": "service_id"}
factKeys = ["clinic_id", "source_appointment_id"]


def readBatch(spark, batchId):

	batchPath = rawPath/"batches"/str(batchId)
	manifestPath = batchPath/"manifest.json"
	checkpointPath = rawPath/"checkpoints"/str(batchId)
	if not manifestPath.is_file() or not checkpointPath.is_file():
		raise ValueError(f"Batch {batchId} is not ready. Run the source extractor first.")

	manifest = json.loads(manifestPath.read_text(encoding="utf-8"))
	if manifest["batchId"] != batchId or manifest["previousBatchId"] != (batchId-1 or None) or manifest["status"] != "complete":
		raise ValueError(f"{manifestPath} does not describe complete batch {batchId}")

	rowCounts = {file["table"]: file["rowCount"] for file in manifest["files"]}
	sources = {}
	for table, schema in sourceSchemas.items():

		path = batchPath/f"{table}.parquet"
		frame = spark.read.parquet(str(path))
		if frame.schema.simpleString() != StructType.fromDDL(schema).simpleString():
			raise ValueError(f"Unexpected schema in {path}")
		if frame.count() != rowCounts[table]:
			raise ValueError(f"Unexpected row count in {path}")
		sources[table] = frame

	return sources, rowCounts["appointments"]


def missingValue(columns):
	return sql.coalesce(*[sql.when(sql.col(column).isNull(), sql.lit(f"Missing {column}")) for column in columns])


def splitRows(frame, reason):

	checked = frame.withColumn("rejection_reason", reason)
	valid = checked.where(sql.col("rejection_reason").isNull()).drop("rejection_reason")
	rejected = checked.where(sql.col("rejection_reason").isNotNull())

	return valid, rejected


def transformDimensions(sources):

	dimensions = {}
	rejected = {}
	for table, keys in dimensionKeys.items():

		source = sources[table]
		duplicates = source.dropna(subset=keys).groupBy(*keys).count().where("count > 1").take(1)
		if duplicates:
			key = tuple(duplicates[0][column] for column in keys)
			raise ValueError(f"Duplicate key in {table}: {key}")

		dimensions[table], rejected[table] = splitRows(source, missingValue(source.columns))

	specialties = dimensions["specialties"].select("clinic_id", "specialty_id", sql.col("name").alias("specialty_name"))
	for table in ("professionals", "services"):
		frame = dimensions[table].join(specialties, ["clinic_id", "specialty_id"], "left")
		missingSpecialty = sql.when(sql.col("specialty_name").isNull(), sql.lit("Specialty not found"))
		dimensions[table], missing = splitRows(frame, missingSpecialty)
		rejected[table] = rejected[table].unionByName(missing.select(*sources[table].columns, "rejection_reason"))

	tables = {
		"dim_clinic": dimensions["clinics"].select(
			sql.sha2("clinic_id", 256).alias("clinic_id"), sql.col("clinic_id").alias("source_clinic_id"),
			sql.col("name").alias("clinic_name"), "time_zone",
		),
		"dim_professional": dimensions["professionals"].select(
			sql.sha2(sql.concat_ws(":", "clinic_id", "professional_id"), 256).alias("professional_id"),
			sql.col("clinic_id").alias("source_clinic_id"), sql.col("professional_id").alias("source_professional_id"), "specialty_name",
		),
		"dim_service": dimensions["services"].select(
			sql.sha2(sql.concat_ws(":", "clinic_id", "service_id"), 256).alias("service_id"),
			sql.col("clinic_id").alias("source_clinic_id"), sql.col("service_id").alias("source_service_id"),
			sql.col("name").alias("service_name"), "specialty_name",
		),
	}

	return tables, rejected


def transformAppointments(appointments, dimensions):

	required = [column for column in appointments.columns if column not in ("created_at", "previous_appointment_id")]
	states = ("reserved", "attended", "absent", "cancelled", "rescheduled")
	invalidField = sql.coalesce(
		missingValue(required),
		sql.when(~sql.col("state").isin(*states), sql.lit("Invalid appointment state")),
		sql.when(sql.col("version") < 1, sql.lit("Invalid appointment version")),
		sql.when(sql.col("end_at") <= sql.col("start_at"), sql.lit("Invalid appointment interval")),
	)
	valid, rejected = splitRows(appointments, invalidField)
	clinics = dimensions["dim_clinic"].select(sql.col("source_clinic_id").alias("clinic_id"), sql.col("clinic_id").alias("clinic_key"), "time_zone")
	professionals = dimensions["dim_professional"].select(
		sql.col("source_clinic_id").alias("clinic_id"), sql.col("source_professional_id").alias("professional_id"),
		sql.col("professional_id").alias("professional_key"),
	)
	services = dimensions["dim_service"].select(
		sql.col("source_clinic_id").alias("clinic_id"), sql.col("source_service_id").alias("service_id"),
		sql.col("service_id").alias("service_key"),
	)
	joined = valid.join(clinics, "clinic_id", "left").join(professionals, ["clinic_id", "professional_id"], "left")
	joined = joined.join(services, ["clinic_id", "service_id"], "left")
	missingReference = (
		sql.when(sql.col("clinic_key").isNull(), sql.lit("Clinic not found"))
		.when(sql.col("professional_key").isNull(), sql.lit("Professional not found"))
		.when(sql.col("service_key").isNull(), sql.lit("Service not found"))
	)
	valid, missing = splitRows(joined, missingReference)
	window = Window.partitionBy("clinic_id", "appointment_id")
	latest = valid.dropDuplicates().withColumn("latest_version", sql.max("version").over(window)).where("version = latest_version")
	conflictingVersion = sql.when(sql.count("*").over(window) > 1, sql.lit("Conflicting appointment version"))
	valid, conflicts = splitRows(latest, conflictingVersion)
	rejectionColumns = [*appointments.columns, "rejection_reason"]
	rejected = rejected.unionByName(missing.select(*rejectionColumns)).unionByName(conflicts.select(*rejectionColumns))

	dates = valid.withColumn("created_date", sql.to_date(sql.from_utc_timestamp("created_at", sql.col("time_zone"))))
	dates = dates.withColumn("scheduled_date", sql.to_date(sql.from_utc_timestamp("start_at", sql.col("time_zone"))))
	facts = dates.select(
		sql.col("clinic_key").alias("clinic_id"), sql.col("appointment_id").alias("source_appointment_id"),
		sql.col("professional_key").alias("professional_id"), sql.col("service_key").alias("service_id"),
		sql.col("previous_appointment_id").alias("source_previous_appointment_id"),
		sql.date_format("created_date", "yyyyMMdd").cast("int").alias("created_date_id"),
		sql.date_format("scheduled_date", "yyyyMMdd").cast("int").alias("scheduled_date_id"),
		"created_at", sql.col("start_at").alias("scheduled_start_at"), "state", "version",
		sql.trunc("scheduled_date", "month").alias("scheduled_month"),
	)

	return facts, rejected


def buildCalendar(facts, current=None):

	created = facts.select(sql.to_date(sql.col("created_date_id").cast("string"), "yyyyMMdd").alias("calendar_date"))
	scheduled = facts.select(sql.to_date(sql.col("scheduled_date_id").cast("string"), "yyyyMMdd").alias("calendar_date"))
	days = created.unionByName(scheduled)
	if current is not None:
		days = days.unionByName(current.select("calendar_date"))

	limits = days.agg(sql.min("calendar_date").alias("first_date"), sql.max("calendar_date").alias("last_date"))
	calendar = limits.select(sql.explode(sql.sequence("first_date", "last_date")).alias("calendar_date"))

	return calendar.select(sql.date_format("calendar_date", "yyyyMMdd").cast("int").alias("date_id"), "calendar_date")


def readReplayAppointments(spark, month, clinics):

	paths = [str(rawPath/"batches"/str(batchId)/"appointments.parquet") for batchId in completedBatchIds()]
	appointments = spark.read.schema(sourceSchemas["appointments"]).parquet(*paths)
	clinicTimes = clinics.select(sql.col("source_clinic_id").alias("clinic_id"), "time_zone")
	scheduledDate = sql.to_date(sql.from_utc_timestamp("start_at", sql.col("time_zone")))
	keys = ["clinic_id", "appointment_id"]
	selected = (
		appointments.join(clinicTimes, "clinic_id")
		.where(sql.trunc(scheduledDate, "month") == sql.lit(f"{month}-01").cast("date"))
		.select(*keys)
	)

	return appointments.join(selected, keys, "left_semi")


def rebuildPartitions(current, facts):

	stored = current.select(*factKeys, sql.col("version").alias("stored_version"), sql.col("scheduled_month").alias("stored_month"))
	changes = facts.join(stored, factKeys, "left").where("stored_version IS NULL OR version > stored_version").cache()
	appliedCount = changes.count()
	affected = changes.select("scheduled_month").unionByName(changes.select(sql.col("stored_month").alias("scheduled_month")))
	months = sorted(row.scheduled_month for row in affected.dropna().distinct().collect())
	unchanged = current.where(sql.col("scheduled_month").isin(months)).join(changes.select(*factKeys), factKeys, "left_anti")

	return unchanged.unionByName(changes.select(*facts.columns)), [month.isoformat() for month in months], appliedCount


def prepareBatch(spark, batchId):

	stagePath = stageDirectory(batchId)
	current = {}
	if batchId != 1:
		current = {table: spark.table(f"{warehouseName}.{table}") for table in warehouseSchemas}

	if isinstance(batchId, str):
		dimensions = {table: current[table] for table in warehouseDimensionKeys}
		appointments = readReplayAppointments(spark, batchId, dimensions["dim_clinic"])
		readCount = appointments.count()
		tables, rejected = {}, {}
	else:

		sources, readCount = readBatch(spark, batchId)
		appointments = sources["appointments"]
		dimensions, rejected = transformDimensions(sources)
		if current:
			for table, key in warehouseDimensionKeys.items():
				incoming = dimensions[table]
				dimensions[table] = current[table].join(incoming.select(key), key, "left_anti").unionByName(incoming)

		tables = dict(dimensions)

	facts, rejected["appointments"] = transformAppointments(appointments, dimensions)
	rejectedCount = rejected["appointments"].count()
	if current:
		facts, months, appliedCount = rebuildPartitions(current["fact_appointment"], facts)
	else:
		appliedCount = facts.count()
		months = sorted(row.scheduled_month.isoformat() for row in facts.select("scheduled_month").distinct().collect())

	if months or not current:
		tables["fact_appointment"] = facts
		tables["dim_date"] = buildCalendar(facts, current.get("dim_date"))

	if stagePath.exists():
		shutil.rmtree(stagePath)

	rowCounts = {}
	for table, frame in tables.items():

		rowCounts[table] = frame.count()
		writer = frame.write
		if table == "fact_appointment":
			writer = writer.partitionBy("scheduled_month")

		writer.parquet(str(stagePath/table))

	for table, frame in rejected.items():
		frame.write.parquet(str(stagePath/"quarantine"/table))

	emptyMonths = [month for month in months if not (stagePath/"fact_appointment"/f"scheduled_month={month}").is_dir()]
	publication = {
		"batch_id": batchId, "status": "prepared", "row_counts": rowCounts,
		"partitions": dict.fromkeys(months, "pending"), "empty_months": emptyMonths,
		"appointment_counts": {
			"read_count": readCount, "valid_count": readCount-rejectedCount,
			"rejected_count": rejectedCount, "applied_count": appliedCount,
		},
	}
	lastCompletion = readPublication(batchId).get("completed_at")
	if lastCompletion is not None:
		publication["completed_at"] = lastCompletion
	writePublication(publication)


def validateBatch(spark, publication):

	stagePath = stageDirectory(publication["batch_id"])
	for table, count in publication["row_counts"].items():
		actual = spark.read.schema(warehouseSchemas[table]).parquet(str(stagePath/table)).count()
		if actual != count:
			raise ValueError(f"Unexpected staged row count in {table}")

	publication["status"] = "validated"
	writePublication(publication)


def replaceDirectory(source, target):

	if not source.is_dir():
		raise FileNotFoundError(f"Missing staged directory: {source}")
	if target.exists():
		shutil.rmtree(target)

	shutil.copytree(source, target)


def publishBatch(spark, publication):

	batchId = publication["batch_id"]
	stagePath = stageDirectory(batchId)
	for table in publication["row_counts"]:
		if table != "fact_appointment":
			replaceDirectory(stagePath/table, warehousePath/table)

	factPath = warehousePath/"fact_appointment"
	factPath.mkdir(exist_ok=True)
	for month, status in publication["partitions"].items():

		if status == "complete":
			continue

		name = f"scheduled_month={month}"
		target = factPath/name
		if month in publication.get("empty_months", []):
			if target.exists():
				shutil.rmtree(target)
		else:
			replaceDirectory(stagePath/"fact_appointment"/name, target)

		publication["partitions"][month] = "complete"
		writePublication(publication)

	if batchId == 1:

		spark.sql(f"CREATE SCHEMA IF NOT EXISTS {warehouseName} LOCATION '{warehousePath.as_uri()}'")
		for table, schema in warehouseSchemas.items():
			path = warehousePath/table
			partition = "PARTITIONED BY (scheduled_month)" if table == "fact_appointment" else ""
			spark.sql(f"CREATE TABLE IF NOT EXISTS {warehouseName}.{table} ({schema}) USING PARQUET {partition} LOCATION '{path.as_uri()}'")

	if publication["partitions"]:
		spark.sql(f"REPAIR TABLE {warehouseName}.fact_appointment SYNC PARTITIONS")

	for statement in Path(__file__).with_name("warehouse-views.sql").read_text(encoding="utf-8").strip().rstrip(";").split(";"):
		spark.sql(statement)

	replaceDirectory(stagePath/"quarantine", warehousePath/"quarantine"/str(batchId))
	publication["status"] = "complete"
	publication["completed_at"] = datetime.now(timezone.utc).isoformat()
	writePublication(publication)
	shutil.rmtree(stagePath)


def main():

	parser = argparse.ArgumentParser()
	parser.add_argument("mode", choices=["historical", "incremental"])
	parser.add_argument("step", choices=["prepare", "validate", "publish"])
	parser.add_argument("batch", nargs="?", type=parseBatchId)
	args = parser.parse_args()
	batchId = args.batch if args.mode == "incremental" else 1
	if batchId is None or (args.mode == "incremental" and batchId == 1):
		parser.error("Choose an incremental batch ID or month")

	step = args.step
	publication = readPublication(batchId)
	status = publication["status"]
	if status == "complete" and isinstance(batchId, int):
		print(f"Batch {batchId} is already applied")
		return

	allowedSteps = {"prepare": ("new", "prepared", "validated", "complete"), "validate": ("prepared", "validated"), "publish": ("publishing",)}
	if status not in allowedSteps[step]:
		raise ValueError(f"Cannot {step} batch {batchId} while its status is {status}")

	spark = SparkSession.builder.appName(f"{args.mode}-batch-{step}").enableHiveSupport().getOrCreate()
	try:
		if step == "prepare":
			prepareBatch(spark, batchId)
		elif step == "validate":
			validateBatch(spark, publication)
		else:
			publishBatch(spark, publication)
	finally:
		spark.stop()


if __name__ == "__main__":
	main()
