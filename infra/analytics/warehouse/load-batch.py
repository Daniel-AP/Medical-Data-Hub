import argparse
import json
import shutil
from datetime import datetime, timezone
from pathlib import Path

from publication import batchId, readPublication, stagePath, warehouseName, warehousePath, writePublication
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


def readBatch(spark):

	batchPath = Path("/raw/batches")/str(batchId)
	manifestPath = batchPath/"manifest.json"
	checkpointPath = Path("/raw/checkpoints")/str(batchId)
	if not manifestPath.is_file() or not checkpointPath.is_file():
		raise ValueError(f"Historical batch {batchId} is not ready. Run the source extractor first.")

	manifest = json.loads(manifestPath.read_text(encoding="utf-8"))
	if manifest["batchId"] != batchId or manifest["previousBatchId"] is not None or manifest["status"] != "complete":
		raise ValueError(f"{manifestPath} does not describe the complete initial batch")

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

	return sources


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


def transformBatch(sources):

	tables, rejected = transformDimensions(sources)
	appointments = sources["appointments"]
	required = [column for column in appointments.columns if column not in ("created_at", "previous_appointment_id")]
	states = ("reserved", "attended", "absent", "cancelled", "rescheduled")
	invalidField = sql.coalesce(
		missingValue(required),
		sql.when(~sql.col("state").isin(*states), sql.lit("Invalid appointment state")),
		sql.when(sql.col("version") < 1, sql.lit("Invalid appointment version")),
		sql.when(sql.col("end_at") <= sql.col("start_at"), sql.lit("Invalid appointment interval")),
	)
	valid, rejected["appointments"] = splitRows(appointments, invalidField)
	clinics = tables["dim_clinic"].select(sql.col("source_clinic_id").alias("clinic_id"), sql.col("clinic_id").alias("clinic_key"), "time_zone")
	professionals = tables["dim_professional"].select(
		sql.col("source_clinic_id").alias("clinic_id"), sql.col("source_professional_id").alias("professional_id"),
		sql.col("professional_id").alias("professional_key"),
	)
	services = tables["dim_service"].select(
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
	rejected["appointments"] = rejected["appointments"].unionByName(missing.select(*rejectionColumns)).unionByName(conflicts.select(*rejectionColumns))

	dates = valid.withColumn("created_date", sql.to_date(sql.from_utc_timestamp("created_at", sql.col("time_zone"))))
	dates = dates.withColumn("scheduled_date", sql.to_date(sql.from_utc_timestamp("start_at", sql.col("time_zone"))))
	createdDates = dates.select(sql.col("created_date").alias("calendar_date"))
	scheduledDates = dates.select(sql.col("scheduled_date").alias("calendar_date"))
	calendar = createdDates.unionByName(scheduledDates)
	calendar = calendar.agg(sql.min("calendar_date").alias("first_date"), sql.max("calendar_date").alias("last_date"))
	calendar = calendar.select(sql.explode(sql.sequence("first_date", "last_date")).alias("calendar_date"))
	tables["dim_date"] = calendar.select(sql.date_format("calendar_date", "yyyyMMdd").cast("int").alias("date_id"), "calendar_date")
	tables["fact_appointment"] = dates.select(
		sql.col("clinic_key").alias("clinic_id"), sql.col("appointment_id").alias("source_appointment_id"),
		sql.col("professional_key").alias("professional_id"), sql.col("service_key").alias("service_id"),
		sql.col("previous_appointment_id").alias("source_previous_appointment_id"),
		sql.date_format("created_date", "yyyyMMdd").cast("int").alias("created_date_id"),
		sql.date_format("scheduled_date", "yyyyMMdd").cast("int").alias("scheduled_date_id"),
		"created_at", sql.col("start_at").alias("scheduled_start_at"), "state", "version",
		sql.trunc("scheduled_date", "month").alias("scheduled_month"),
	)

	return tables, rejected


def prepareBatch(spark):

	sources = readBatch(spark)
	tables, rejected = transformBatch(sources)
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

	months = sorted(path.name.removeprefix("scheduled_month=") for path in (stagePath/"fact_appointment").glob("scheduled_month=*"))
	writePublication({
		"batch_id": batchId, "status": "prepared", "row_counts": rowCounts,
		"partitions": dict.fromkeys(months, "pending"),
	})


def validateBatch(spark, publication):

	for table, schema in warehouseSchemas.items():
		actual = spark.read.schema(schema).parquet(str(stagePath/table)).count()
		if actual != publication["row_counts"][table]:
			raise ValueError(f"Unexpected staged row count in {table}")

	publication["status"] = "validated"
	writePublication(publication)


def replaceDirectory(source, target):
	if target.exists():
		shutil.rmtree(target)
	shutil.copytree(source, target)


def publishBatch(spark, publication):

	publication["status"] = "publishing"
	writePublication(publication)
	spark.sql(f"CREATE SCHEMA IF NOT EXISTS {warehouseName} LOCATION '{warehousePath.as_uri()}'")

	for table, schema in warehouseSchemas.items():

		path = warehousePath/table
		replaceDirectory(stagePath/table, path)
		partition = "PARTITIONED BY (scheduled_month)" if table == "fact_appointment" else ""
		spark.sql(f"CREATE TABLE IF NOT EXISTS {warehouseName}.{table} ({schema}) USING PARQUET {partition} LOCATION '{path.as_uri()}'")

	spark.sql(f"REPAIR TABLE {warehouseName}.fact_appointment SYNC PARTITIONS")
	replaceDirectory(stagePath/"quarantine", warehousePath/"quarantine"/str(batchId))
	publication["partitions"] = dict.fromkeys(publication["partitions"], "complete")
	publication["status"] = "complete"
	publication["completed_at"] = datetime.now(timezone.utc).isoformat()
	writePublication(publication)
	shutil.rmtree(stagePath)


def main():

	parser = argparse.ArgumentParser()
	parser.add_argument("mode", choices=["historical"])
	parser.add_argument("step", choices=["prepare", "validate", "publish"])
	step = parser.parse_args().step
	publication = readPublication()
	status = publication["status"]
	if status == "complete":
		print(f"Historical batch {batchId} is already applied")
		return

	allowedSteps = {"prepare": ("new", "prepared", "validated"), "validate": ("prepared",), "publish": ("validated", "publishing")}
	if status not in allowedSteps[step]:
		raise ValueError(f"Cannot {step} historical batch {batchId} while its status is {status}")

	spark = (
		SparkSession.builder.appName(f"historical-batch-{step}")
		.enableHiveSupport().getOrCreate()
	)
	try:
		if step == "prepare":
			prepareBatch(spark)
		elif step == "validate":
			validateBatch(spark, publication)
		else:
			publishBatch(spark, publication)
	finally:
		spark.stop()


if __name__ == "__main__":
	main()
