import argparse
from datetime import datetime, timedelta, timezone
from pathlib import Path
from random import Random
from uuid import UUID

from fixture import writeBatch
from pyspark.sql import SparkSession


def generate(appointmentCount, seed):

	random = Random(seed)
	tables = {name: [] for name in ("appointments", "clinics", "professionals", "services", "specialties")}
	assignments = []
	for clinicNumber in range(1, 4):

		clinicId = str(UUID(int=clinicNumber))
		tables["clinics"].append((clinicId, f"Performance Clinic {clinicNumber}", "America/Costa_Rica"))
		for specialtyNumber in range(1, 3):

			specialtyId = str(UUID(int=clinicNumber*100+specialtyNumber))
			serviceId = str(UUID(int=clinicNumber*1000+specialtyNumber))
			tables["specialties"].append((clinicId, specialtyId, f"Specialty {specialtyNumber}"))
			tables["services"].append((clinicId, serviceId, specialtyId, f"Service {specialtyNumber}", 30))
			for professionalNumber in range(1, 3):
				professionalId = str(UUID(int=clinicNumber*10000+specialtyNumber*10+professionalNumber))
				tables["professionals"].append((clinicId, professionalId, specialtyId))
				assignments.append((clinicId, professionalId, serviceId))

	states = ("reserved", "attended", "absent", "cancelled", "rescheduled")
	for index in range(appointmentCount):

		clinicId, professionalId, serviceId = random.choice(assignments)
		startAt = datetime(2026, index%12+1, random.randrange(1, 29), random.randrange(14, 22), tzinfo=timezone.utc)
		createdAt = startAt-timedelta(hours=random.randrange(1, 169))
		tables["appointments"].append((
			clinicId, str(UUID(int=index+1)), professionalId, serviceId, createdAt, startAt,
			startAt+timedelta(minutes=30), random.choice(states), None, 1,
		))

	return tables


if __name__ == "__main__":

	parser = argparse.ArgumentParser()
	parser.add_argument("--appointments", type=int, default=100_000)
	parser.add_argument("--seed", type=int, default=42)
	args = parser.parse_args()
	if args.appointments < 1:
		parser.error("--appointments must be positive")

	spark = SparkSession.builder.appName("performance-fixture").getOrCreate()
	try:
		writeBatch(spark, Path("/fixtures"), 1, generate(args.appointments, args.seed))
	finally:
		spark.stop()
