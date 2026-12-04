from datetime import datetime, timedelta, timezone
from pathlib import Path

from fixture import writeBatch
from pyspark.sql import SparkSession


spark = SparkSession.builder.appName("warehouse-fixture").getOrCreate()
fixturePath = Path("/fixtures")
clinicId = "00000000-0000-0000-0000-000000000001"
otherClinicId = "00000000-0000-0000-0000-000000000008"
thirdClinicId = "00000000-0000-0000-0000-000000000015"
professionalId = "00000000-0000-0000-0000-000000000002"
serviceId = "00000000-0000-0000-0000-000000000003"
rescheduleServiceId = "00000000-0000-0000-0000-000000000009"
specialtyId = "00000000-0000-0000-0000-000000000004"
appointmentId = "00000000-0000-0000-0000-000000000005"
invalidId = "00000000-0000-0000-0000-000000000006"
unchangedId = "00000000-0000-0000-0000-000000000007"
originalId = "00000000-0000-0000-0000-000000000014"
thirdProfessionalId = "00000000-0000-0000-0000-000000000016"
thirdSpecialtyId = "00000000-0000-0000-0000-000000000017"
createdAt = datetime(2026, 5, 1, 4, tzinfo=timezone.utc)
startAt = datetime(2026, 5, 2, 5, tzinfo=timezone.utc)
endAt = datetime(2026, 5, 2, 5, 30, tzinfo=timezone.utc)
appointment = (clinicId, appointmentId, professionalId, serviceId, createdAt, startAt, endAt, "attended", None, 1)
invalid = (clinicId, invalidId, professionalId, serviceId, createdAt, endAt, startAt, "reserved", None, 1)
unchanged = (clinicId, unchangedId, professionalId, serviceId, createdAt, startAt, endAt, "reserved", originalId, 2)
stale = (clinicId, unchangedId, professionalId, serviceId, createdAt, startAt, endAt, "cancelled", originalId, 1)
movedStart = datetime(2026, 6, 2, 5, tzinfo=timezone.utc)
movedEnd = datetime(2026, 6, 2, 5, 30, tzinfo=timezone.utc)
moved = (clinicId, appointmentId, professionalId, serviceId, createdAt, movedStart, movedEnd, "cancelled", None, 2)
attended = (clinicId, "00000000-0000-0000-0000-000000000010", professionalId, serviceId, None, startAt, endAt, "attended", None, 1)
absent = (clinicId, "00000000-0000-0000-0000-000000000011", professionalId, serviceId, startAt-timedelta(hours=8), startAt, endAt, "absent", None, 1)
rescheduled = (clinicId, "00000000-0000-0000-0000-000000000012", professionalId, rescheduleServiceId, createdAt, startAt, endAt, "rescheduled", None, 2)
other = (otherClinicId, "00000000-0000-0000-0000-000000000013", professionalId, serviceId, createdAt, startAt, endAt, "attended", None, 1)
original = (clinicId, originalId, professionalId, serviceId, createdAt, startAt-timedelta(hours=1),
	endAt-timedelta(hours=1), "rescheduled", None, 2)
third = (thirdClinicId, "00000000-0000-0000-0000-000000000018", thirdProfessionalId, serviceId, createdAt,
	startAt.replace(month=7), endAt.replace(month=7), "reserved", None, 1)

services = [
	(clinicId, serviceId, specialtyId, "Test Service", 30),
	(clinicId, rescheduleServiceId, specialtyId, "Reschedule Service", 30),
	(otherClinicId, serviceId, specialtyId, "Other Service", 30),
	(thirdClinicId, serviceId, thirdSpecialtyId, "Third Service", 30),
]

tables = {
	"appointments": [appointment, appointment, invalid, unchanged, attended, absent, rescheduled, other, original, third],
	"clinics": [
		(clinicId, "Test Clinic", "America/Costa_Rica"),
		(otherClinicId, "Other Clinic", "America/Costa_Rica"),
		(thirdClinicId, "Third Clinic", "America/Costa_Rica"),
	],
	"professionals": [
		(clinicId, professionalId, specialtyId),
		(otherClinicId, professionalId, specialtyId),
		(thirdClinicId, thirdProfessionalId, thirdSpecialtyId),
	],
	"services": services,
	"specialties": [
		(clinicId, specialtyId, "Test Specialty"),
		(otherClinicId, specialtyId, "Test Specialty"),
		(thirdClinicId, thirdSpecialtyId, "Third Specialty"),
	],
}


try:

	writeBatch(spark, fixturePath, 1, tables)
	writeBatch(spark, fixturePath, 2, tables | {
		"appointments": [moved, stale],
		"services": [(clinicId, serviceId, specialtyId, "Updated Service", 30), *services[1:]],
	})

finally:
	spark.stop()
