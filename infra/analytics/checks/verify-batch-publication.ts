import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { asyncBufferFromFile, parquetMetadata, parquetReadObjects } from "hyparquet";
import { Client } from "pg";
import { extractSourceBatch } from "../extraction/extract-source-batch.ts";
import { createSourceFixture } from "./source-fixture.ts";

const interruptExtraction = async (root: string, target: string) => {

	const moduleUrl = new URL("../extraction/extract-source-batch.ts", import.meta.url).href;
	const child = spawn(process.execPath, ["--input-type=module", "--eval", `
		import fs from "node:fs/promises";
		const writeFile = fs.writeFile;
		fs.writeFile = async (path, data, options) => {
			if(path.endsWith(process.env.TEST_INTERRUPTION_TARGET)) {
				if(path.endsWith(".parquet")) {
					await writeFile(path, data.subarray(0, Math.floor(data.length/2)), options);
				}
				process.kill(process.pid, "SIGKILL");
			}
			await writeFile(path, data, options);
		};
		const { extractSourceBatch } = await import(process.env.TEST_EXTRACTION_MODULE);
		await extractSourceBatch(process.env.SOURCE_BATCH_TEST_READER_URL, process.env.TEST_RAW_BATCH_DIRECTORY);
	`], {
		env: { ...process.env, TEST_EXTRACTION_MODULE: moduleUrl, TEST_RAW_BATCH_DIRECTORY: root, TEST_INTERRUPTION_TARGET: target },
		stdio: "inherit",
	});
	assert.deepEqual(await once(child, "close"), [null, "SIGKILL"]);

};

const readAppointments = async (batchDirectory: string) => {

	const file = await asyncBufferFromFile(join(batchDirectory, "appointments.parquet"));
	const rows = await parquetReadObjects({ file });

	return rows.map(({ appointment_id: appointmentId, state, version }) => ({ appointmentId, state, version }));

};

await test("recovers source batch publication on a persistent filesystem", async (context) => {

	const setupUrl = process.env.SOURCE_BATCH_TEST_DATABASE_URL;
	const readerUrl = process.env.SOURCE_BATCH_TEST_READER_URL;
	assert.ok(setupUrl && readerUrl, "Configure the disposable source database and OLAP reader URLs");
	const writer = new Client({ connectionString: setupUrl });
	const scratch = await fs.mkdtemp(join(tmpdir(), "mdh-batch-publication-"));
	try {

		await writer.connect();
		const { legacyId, unchangedId, insertAppointment } = await createSourceFixture(writer);
		await writer.query("UPDATE public.appointments SET version = 9007199254740992 WHERE appointment_id = $1", [legacyId]);

		await context.test("an interrupted Parquet write stays unpublished and a retry recovers the changes", async () => {

			const root = join(scratch, "during-write");
			await extractSourceBatch(readerUrl, root);
			const newId = randomUUID();
			await insertAppointment(newId);
			await writer.query("UPDATE public.appointments SET state = 'attended' WHERE appointment_id = $1", [legacyId]);
			await interruptExtraction(root, "/clinics.parquet");

			const [staging] = await fs.readdir(join(root, ".staging"));
			const partial = await fs.readFile(join(root, ".staging", staging, "clinics.parquet"));
			assert.ok(partial.length > 0);
			assert.throws(() => parquetMetadata(partial));
			assert.deepEqual(await fs.readdir(join(root, "batches")), ["1"]);
			assert.deepEqual(await fs.readdir(join(root, "checkpoints")), ["1"]);

			const { batchId, previousBatchId, status } = await extractSourceBatch(readerUrl, root);
			assert.deepEqual({ batchId, previousBatchId, status }, { batchId: 2, previousBatchId: 1, status: "complete" });
			assert.deepEqual(new Set(await readAppointments(join(root, "batches", "2"))), new Set([
				{ appointmentId: legacyId, state: "attended", version: 9007199254740993n },
				{ appointmentId: newId, state: "reserved", version: 1n },
			]));
			assert.deepEqual((await fs.readdir(join(root, "checkpoints"))).sort(), ["1", "2"]);

		});

		await context.test("a retry adopts a published batch before opening another source snapshot", async () => {

			const root = join(scratch, "after-publication");
			await extractSourceBatch(readerUrl, root);
			await writer.query("UPDATE public.appointments SET state = 'absent' WHERE appointment_id = $1", [unchangedId]);
			await interruptExtraction(root, "/checkpoints/2");

			assert.deepEqual((await fs.readdir(join(root, "batches"))).sort(), ["1", "2"]);
			assert.deepEqual(await fs.readdir(join(root, "checkpoints")), ["1"]);
			const published = join(root, "batches", "2");
			const manifestBeforeRetry = await fs.readFile(join(published, "manifest.json"), "utf8");
			const adopted = await extractSourceBatch("postgresql://127.0.0.1:1/postgres", root);
			assert.deepEqual(adopted, JSON.parse(manifestBeforeRetry));
			assert.equal(await fs.readFile(join(published, "manifest.json"), "utf8"), manifestBeforeRetry);
			assert.deepEqual(await readAppointments(published), [{ appointmentId: unchangedId, state: "absent", version: 2n }]);
			assert.deepEqual((await fs.readdir(join(root, "checkpoints"))).sort(), ["1", "2"]);

			const next = await extractSourceBatch(readerUrl, root);
			assert.equal(next.previousBatchId, 2);
			assert.deepEqual(await readAppointments(join(root, "batches", "3")), []);

		});

	} finally {
		await writer.end();
		await fs.rm(scratch, { recursive: true, force: true });
	}

});
