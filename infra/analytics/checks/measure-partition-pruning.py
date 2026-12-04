import json
from pathlib import Path
from statistics import median
from time import perf_counter

from pyspark.sql import SparkSession


factPath = Path("/warehouse/medical_data_hub_olap/fact_appointment")
partition = "scheduled_month=2026-05-01"
query = """
	SELECT scheduled_month, state, COUNT(*) AS appointment_count
	FROM medical_data_hub_olap.fact_appointment
	WHERE scheduled_date_id BETWEEN 20260501 AND 20260531
	{monthFilter}
	GROUP BY scheduled_month, state
	ORDER BY scheduled_month, state
"""
baseline = query.format(monthFilter="")
pruned = query.format(monthFilter="AND scheduled_month = DATE '2026-05-01'")


def timeQuery(spark, statement):

	started = perf_counter()
	rows = spark.sql(statement).collect()

	return rows, round((perf_counter()-started)*1000, 2)


def fileVolume(path):

	files = list(path.rglob("*.parquet"))

	return {"files": len(files), "bytes": sum(file.stat().st_size for file in files)}


def measure(spark):

	statements = {"baseline": baseline, "pruned": pruned}
	expected = spark.sql(baseline).collect()
	assert expected == spark.sql(pruned).collect()

	times = {"baseline": [], "pruned": []}
	for order in [
		("baseline", "pruned"), ("pruned", "baseline"), ("baseline", "pruned"),
	]:
		for variant in order:
			rows, elapsed = timeQuery(spark, statements[variant])
			assert rows == expected, variant
			times[variant].append(elapsed)

	plans = {name: spark.sql("EXPLAIN FORMATTED "+statement).first()[0] for name, statement in statements.items()}
	assert "PartitionFilters:" not in plans["baseline"]
	assert "PartitionFilters:" in plans["pruned"]
	result = {
		"spark_version": spark.version,
		"master": spark.sparkContext.master,
		"result": [row.asDict() for row in expected],
		"files": {"baseline": fileVolume(factPath), "pruned": fileVolume(factPath/partition)},
		"runs_ms": times,
		"summary_ms": {
			name: {"median": median(values), "min": min(values), "max": max(values)}
			for name, values in times.items()
		},
		"plans": plans,
	}
	print(json.dumps(result, default=str))


if __name__ == "__main__":

	spark = SparkSession.builder.appName("partition-pruning").enableHiveSupport().getOrCreate()
	spark.sparkContext.setLogLevel("WARN")
	try:
		measure(spark)
	finally:
		spark.stop()
