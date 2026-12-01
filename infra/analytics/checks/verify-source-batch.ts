import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { Client } from "pg";
import { readSourceBatch } from "../extraction/read-source-batch.ts";
import { createSourceFixture } from "./source-fixture.ts";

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
		const { clinicId, specialtyId, professionalId, serviceId, legacyId, unchangedId, insertAppointment } = await createSourceFixture(writer);
		const lateId = randomUUID();

		await writer.query("BEGIN");
		await insertAppointment(lateId);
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
