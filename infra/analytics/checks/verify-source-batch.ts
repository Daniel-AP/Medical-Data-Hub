import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { Client } from "pg";
import { readSourceBatch } from "../extraction/read-source-batch.ts";

const commitAfterSnapshot = async (writer: Client) => {

	for(let attempt = 0; attempt < 200; attempt++) {

		const { rows: [{ waiting }] } = await writer.query<{ waiting: boolean }>(`
			SELECT EXISTS (
			    SELECT 1 FROM pg_locks
			    WHERE relation = 'public.clinics'::regclass AND NOT granted
			      AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
			) AS waiting
		`);
		if(waiting) {
			await writer.query("COMMIT");

			return;
		}
		await setTimeout(25);

	}
	assert.fail("The reader did not reach the dimension query while the writer held the lock");

};

await test("carries late commits into the incremental batch and reads dimensions at the same cut", async () => {

	const setupUrl = process.env.SOURCE_BATCH_TEST_DATABASE_URL;
	const readerUrl = process.env.SOURCE_BATCH_TEST_READER_URL;
	assert.ok(setupUrl && readerUrl, "Configure the disposable source database and OLAP reader URLs");
	const writer = new Client({ connectionString: setupUrl });
	try {

		await writer.connect();
		const clinicId = randomUUID();
		const specialtyId = randomUUID();
		const professionalId = randomUUID();
		const serviceId = randomUUID();
		const userId = randomUUID();
		const patientId = randomUUID();
		const legacyId = randomUUID();
		const unchangedId = randomUUID();
		const lateId = randomUUID();

		await writer.query("INSERT INTO public.clinics (clinic_id, name, time_zone) VALUES ($1, 'Test Clinic', 'America/Costa_Rica')", [clinicId]);
		await writer.query("INSERT INTO public.specialties (specialty_id, clinic_id, name) VALUES ($1, $2, 'Test Specialty')", [specialtyId, clinicId]);
		await writer.query(`
			INSERT INTO public.users (user_id, clinic_id, identity_id, role)
			VALUES ($1, $2, 'synthetic-source-batch-professional', 'healthcare_professional')
		`, [userId, clinicId]);
		await writer.query(`
			INSERT INTO public.professionals (professional_id, clinic_id, user_id, specialty_id) VALUES ($1, $2, $3, $4)
		`, [professionalId, clinicId, userId, specialtyId]);
		await writer.query(`
			INSERT INTO public.services (service_id, clinic_id, specialty_id, name, duration_minutes)
			VALUES ($1, $2, $3, 'Original Service', 30)
		`, [serviceId, clinicId, specialtyId]);
		await writer.query(`
			INSERT INTO public.professional_services (clinic_id, professional_id, service_id) VALUES ($1, $2, $3)
		`, [clinicId, professionalId, serviceId]);
		await writer.query(`
			INSERT INTO public.patients (patient_id, clinic_id, identification, name, date_of_birth, email)
			VALUES ($1, $2, 'test-patient', 'Synthetic Patient', '2000-01-01', 'synthetic@example.invalid')
		`, [patientId, clinicId]);

		const appointmentReferences = [clinicId, professionalId, serviceId, patientId];
		await writer.query(`
			INSERT INTO public.appointments (clinic_id, professional_id, service_id, patient_id, appointment_id, start_at, end_at, created_at)
			VALUES
			    ($1, $2, $3, $4, $5, '2030-01-07 09:00-06', '2030-01-07 09:30-06', NULL),
			    ($1, $2, $3, $4, $6, '2030-01-07 10:00-06', '2030-01-07 10:30-06', DEFAULT)
		`, [...appointmentReferences, legacyId, unchangedId]);

		await writer.query("BEGIN");
		await writer.query(`
			INSERT INTO public.appointments (clinic_id, professional_id, service_id, patient_id, appointment_id, start_at, end_at)
			VALUES ($1, $2, $3, $4, $5, '2030-01-07 11:00-06', '2030-01-07 11:30-06')
		`, [...appointmentReferences, lateId]);
		await writer.query("UPDATE public.appointments SET state = 'attended' WHERE appointment_id = $1", [legacyId]);
		await writer.query("UPDATE public.services SET name = 'Renamed Service' WHERE service_id = $1", [serviceId]);
		await writer.query("LOCK TABLE public.clinics IN ACCESS EXCLUSIVE MODE");
		const [historical] = await Promise.all([readSourceBatch(readerUrl), commitAfterSnapshot(writer)]);

		assert.deepEqual(new Set(historical.appointments.map(({ appointmentId }) => appointmentId)), new Set([legacyId, unchangedId]));
		assert.deepEqual(historical.appointments.find(({ appointmentId }) => appointmentId === legacyId), {
			clinicId, appointmentId: legacyId, professionalId, serviceId, createdAt: null,
			startAt: new Date("2030-01-07T15:00:00Z"), endAt: new Date("2030-01-07T15:30:00Z"),
			state: "reserved", previousAppointmentId: null, version: 1n,
		});
		assert.deepEqual(historical.clinics, [{ clinicId, name: "Test Clinic", timeZone: "America/Costa_Rica" }]);
		assert.deepEqual(historical.professionals, [{ clinicId, professionalId, specialtyId }]);
		assert.deepEqual(historical.services, [{ clinicId, serviceId, specialtyId, name: "Original Service", durationMinutes: 30 }]);
		assert.deepEqual(historical.specialties, [{ clinicId, specialtyId, name: "Test Specialty" }]);

		const incremental = await readSourceBatch(readerUrl, historical.appointmentVersions);
		assert.notEqual(incremental.snapshot, historical.snapshot);
		assert.deepEqual(new Set(incremental.appointments.map(({ appointmentId, version, state }) => [appointmentId, version, state])), new Set([
			[legacyId, 2n, "attended"], [lateId, 1n, "reserved"],
		]));
		assert.deepEqual(incremental.clinics, historical.clinics);
		assert.deepEqual(incremental.professionals, historical.professionals);
		assert.deepEqual(incremental.services, [{ clinicId, serviceId, specialtyId, name: "Renamed Service", durationMinutes: 30 }]);
		assert.deepEqual(incremental.specialties, historical.specialties);
		assert.deepEqual((await readSourceBatch(readerUrl, incremental.appointmentVersions)).appointments, []);

	} finally {
		await writer.end();
	}

});
