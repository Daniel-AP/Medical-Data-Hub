import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parquetMetadata } from "hyparquet";
import type { SchemaElement } from "hyparquet";
import { readSourceBatch } from "./read-source-batch.ts";
import { encodeSourceTable, getParquetSchema, sourceTables } from "./source-parquet.ts";
import type { SourceTable } from "./source-parquet.ts";

type FileManifest = { table: SourceTable; schema: SchemaElement[]; rowCount: number; sha256: string };
type BatchManifest = {
	batchId: number;
	previousBatchId: number | null;
	snapshot: string;
	status: "complete";
	files: FileManifest[];
	appointmentVersions: { rowCount: number; sha256: string };
};

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

const syncDirectory = async (path: string) => {

	const directory = await fs.open(path, "r");
	try {
		await directory.sync();
	} finally {
		await directory.close();
	}

};

const readManifest = async (path: string, batchId: number) => {

	const manifest = JSON.parse(await fs.readFile(join(path, "manifest.json"), "utf8")) as BatchManifest;
	const previousBatchId = batchId === 1 ? null : batchId-1;
	const validCut = manifest.batchId === batchId && manifest.previousBatchId === previousBatchId &&
		typeof manifest.snapshot === "string" && manifest.snapshot.length > 0;
	if(!validCut || manifest.status !== "complete" || manifest.files?.length !== sourceTables.length) {
		throw new Error(`Invalid manifest for source batch ${batchId}`);
	}

	return manifest;

};

const readVersions = async (path: string, manifest: BatchManifest) => {

	const data = await fs.readFile(join(path, "appointment-versions.json"));
	if(sha256(data) !== manifest.appointmentVersions.sha256) {
		throw new Error(`Invalid version map for source batch ${manifest.batchId}`);
	}
	const entries = JSON.parse(data.toString("utf8")) as [string, string][];
	const versions = new Map(entries.map(([key, version]) => [key, BigInt(version)]));
	if(versions.size !== manifest.appointmentVersions.rowCount) {
		throw new Error(`Invalid version count for source batch ${manifest.batchId}`);
	}

	return versions;

};

const validateBatch = async (path: string, batchId: number) => {

	const manifest = await readManifest(path, batchId);
	for(const [index, table] of sourceTables.entries()) {

		const file = manifest.files[index];
		const schema = getParquetSchema(table);
		const data = await fs.readFile(join(path, `${table}.parquet`));
		const metadata = parquetMetadata(data);
		const validSchema = isDeepStrictEqual(file.schema, schema) &&
			isDeepStrictEqual(JSON.parse(JSON.stringify(metadata.schema)), schema);
		if(file.table !== table || !validSchema || file.rowCount !== Number(metadata.num_rows) || file.sha256 !== sha256(data)) {
			throw new Error(`Invalid ${table} file for source batch ${batchId}`);
		}

	}
	await readVersions(path, manifest);

	return manifest;

};

export const extractSourceBatch = async (readerUrl: string, root: string) => {

	const batchDirectory = join(root, "batches");
	const checkpointDirectory = join(root, "checkpoints");
	await fs.mkdir(batchDirectory, { recursive: true });
	await fs.mkdir(checkpointDirectory, { recursive: true });
	const checkpoints = await fs.readdir(checkpointDirectory);
	const previousBatchId = checkpoints.reduce((last, id) => /^[1-9]\d*$/.test(id) ? Math.max(last, Number(id)) : last, 0);
	const batchId = previousBatchId+1;
	const published = join(batchDirectory, String(batchId));
	const alreadyPublished = (await fs.readdir(batchDirectory)).includes(String(batchId));
	let manifest: BatchManifest;

	if(alreadyPublished) {
		manifest = await validateBatch(published, batchId);
	} else {

		let previousVersions: Awaited<ReturnType<typeof readVersions>> | undefined;
		if(previousBatchId > 0) {
			const previous = join(batchDirectory, String(previousBatchId));
			previousVersions = await readVersions(previous, await readManifest(previous, previousBatchId));
		}
		const batch = await readSourceBatch(readerUrl, previousVersions);
		const stagingDirectory = join(root, ".staging");
		await fs.mkdir(stagingDirectory, { recursive: true, mode: 0o700 });
		const staging = await fs.mkdtemp(join(stagingDirectory, `${batchId}-`));
		try {

			const files: FileManifest[] = [];
			for(const table of sourceTables) {
				const { schema, data, rowCount } = encodeSourceTable(batch, table);
				await fs.writeFile(join(staging, `${table}.parquet`), data, { flush: true });
				files.push({ table, schema, rowCount, sha256: sha256(data) });
			}
			const entries = Array.from(batch.appointmentVersions, ([key, version]) => [key, String(version)]);
			const versionData = Buffer.from(JSON.stringify(entries));
			await fs.writeFile(join(staging, "appointment-versions.json"), versionData, { flush: true });
			const batchManifest: BatchManifest = {
				batchId, previousBatchId: previousBatchId || null, snapshot: batch.snapshot, status: "complete", files,
				appointmentVersions: { rowCount: entries.length, sha256: sha256(versionData) },
			};
			await fs.writeFile(join(staging, "manifest.json"), JSON.stringify(batchManifest, null, "\t")+"\n", { flush: true });
			manifest = await validateBatch(staging, batchId);
			await fs.chmod(staging, 0o755);
			await syncDirectory(staging);
			await fs.rename(staging, published);

		} finally {
			await fs.rm(staging, { recursive: true, force: true });
		}

	}
	await syncDirectory(batchDirectory);
	await fs.writeFile(join(checkpointDirectory, String(batchId)), "", { flag: "a", flush: true });
	await syncDirectory(checkpointDirectory);
	await syncDirectory(root);

	return manifest;

};

if(import.meta.main) {

	const { OLAP_READER_URL, OLAP_READER_PASSWORD, POSTGRES_DB, RAW_BATCH_DIRECTORY } = process.env;
	const readerUrl = OLAP_READER_URL || (OLAP_READER_PASSWORD && POSTGRES_DB
		? `postgresql://medical_data_hub_olap_reader:${encodeURIComponent(OLAP_READER_PASSWORD)}@postgres:5432/${encodeURIComponent(POSTGRES_DB)}`
		: "");
	if(!readerUrl || !RAW_BATCH_DIRECTORY) {
		console.error("Set OLAP_READER_URL or OLAP_READER_PASSWORD and POSTGRES_DB, and set RAW_BATCH_DIRECTORY");
		process.exitCode = 1;
	} else {

		try {
			const { batchId } = await extractSourceBatch(readerUrl, RAW_BATCH_DIRECTORY);
			console.log(`Source batch ${batchId} is ready`);
		} catch {
			console.error("Source batch extraction failed");
			process.exitCode = 1;
		}

	}

}
