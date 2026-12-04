import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createTestCompose, querySpark } from "../compose.ts";
import { loadHistoricalBatch } from "../warehouse/load-historical-batch.ts";
import { createAirflow, dagId, waitFor } from "./airflow-runs.ts";

const clinicAccounts = ["1", "8"].map((suffix, index) => ({
	username: `clinic_${index+1}`,
	clinicId: `00000000-0000-0000-0000-00000000000${suffix}`,
	password: randomBytes(24).toString("hex"),
}));
const { project, compose } = createTestCompose("warehouse", {
	SUPERSET_CLINIC_ACCOUNTS: JSON.stringify(clinicAccounts),
});
const checksPath = fileURLToPath(new URL(".", import.meta.url));
const factQuery = `
	SELECT concat_ws('|', CAST(count(*) AS STRING), first(c.clinic_name), first(p.specialty_name),
		first(s.service_name), CAST(first(dc.calendar_date) AS STRING), CAST(first(ds.calendar_date) AS STRING),
		CAST(first(a.scheduled_month) AS STRING), first(a.state))
	FROM medical_data_hub_olap.fact_appointment a
	LEFT JOIN medical_data_hub_olap.dim_clinic c ON c.clinic_id = a.clinic_id
	LEFT JOIN medical_data_hub_olap.dim_professional p ON p.professional_id = a.professional_id
	LEFT JOIN medical_data_hub_olap.dim_service s ON s.service_id = a.service_id
	LEFT JOIN medical_data_hub_olap.dim_date dc ON dc.date_id = a.created_date_id
	LEFT JOIN medical_data_hub_olap.dim_date ds ON ds.date_id = a.scheduled_date_id
	WHERE a.source_appointment_id = '00000000-0000-0000-0000-000000000005'
`;
const expectedFact = "1|Test Clinic|Test Specialty|Test Service|2026-04-30|2026-05-01|2026-05-01|attended";
const clinicKey = createHash("sha256").update(clinicAccounts[0].clinicId).digest("hex");
const indicatorsQuery = readFileSync(new URL("../warehouse/appointment-indicators.sql", import.meta.url), "utf8")
	.replaceAll(":clinic_id", `'${clinicKey}'`)
	.replaceAll(":start_date", "DATE '2026-05-01'")
	.replaceAll(":end_date", "DATE '2026-07-31'")
	.trimEnd().replace(/;$/, "");
const repeatQuery = `
	SELECT to_json(struct(*)) FROM medical_data_hub_olap.fact_appointment
	ORDER BY clinic_id, source_appointment_id;
	${indicatorsQuery}
`;
const versionsQuery = `
	SELECT concat_ws('|', right(a.source_appointment_id, 1), CAST(a.version AS STRING),
		CAST(a.scheduled_month AS STRING), a.state, s.service_name)
	FROM medical_data_hub_olap.fact_appointment a
	JOIN medical_data_hub_olap.dim_service s ON s.service_id = a.service_id
	WHERE a.source_appointment_id IN ('00000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-000000000007')
	ORDER BY a.source_appointment_id
`;
const expectedVersions = "5|2|2026-06-01|cancelled|Updated Service\n7|2|2026-05-01|reserved|Updated Service";
const target = "/warehouse/medical_data_hub_olap/fact_appointment/scheduled_month=2026-06-01";
const runPython = (code: string) => compose.read(["run", "--rm", "-T", "--no-deps", "--entrypoint", "python3", "spark-job", "-c", code]);
const readPublication = (id: string) => {

	const path = `/warehouse/medical_data_hub_olap/publications/${id}.json`;

	return JSON.parse(runPython(`from pathlib import Path; print(Path(${JSON.stringify(path)}).read_text())`));

};
const { cli: airflow, trigger, listRuns, waitForRun } = createAirflow(compose);

const startScheduledRun = async () => {

	const due = compose.read(["exec", "-T", "-e", "AIRFLOW__LOGGING__LOGGING_LEVEL=ERROR", "airflow", "python", "-"], `
from airflow.models.dag import DagModel
from airflow.utils.session import create_session
from pendulum import instance

with create_session() as session:
	dag = session.get(DagModel, ${JSON.stringify(dagId)})
	nextRun = instance(dag.next_dagrun_create_after).in_timezone("America/Costa_Rica")
	assert (nextRun.hour, nextRun.minute) == (3, 0), nextRun
	# Make the last daily slot due in the disposable Airflow database
	due = nextRun.subtract(days=1).in_timezone("UTC")
	dag.next_dagrun = due
	dag.next_dagrun_create_after = due
	dag.next_dagrun_data_interval_start = due
	dag.next_dagrun_data_interval_end = due
	dag.is_paused = False
	print(due.isoformat())
`);
	const dueAt = Date.parse(due);
	let runId: string | undefined;
	await waitFor(() => {
		const run = listRuns().find(entry => entry.run_id.startsWith("scheduled__") && Date.parse(entry.run_after) === dueAt);
		runId = run?.run_id;
		return runId !== undefined;
	}, "scheduled warehouse run");

	assert.ok(runId);

	return runId;

};

const verifySyntheticWarehouse = async () => {

	try {

		compose.run("up", "-d", "--build", "--wait", "airflow");
		const dags = JSON.parse(airflow("dags", "list", "--local", "-o", "json")) as { dag_id: string }[];
		assert.ok(dags.some(dag => dag.dag_id === dagId), "Airflow discovers the warehouse DAG");
		await waitFor(() => {
			const registered = JSON.parse(airflow("dags", "list", "-o", "json")) as { dag_id: string; is_paused: string }[];

			return registered.some(dag => dag.dag_id === dagId && dag.is_paused === "True");
		}, "paused warehouse DAG");

		compose.run("build", "spark-job", "spark-thrift", "hive-metastore", "superset");
		compose.run(
			"run", "--rm", "-T", "--volume", `${project}_analytics-raw:/fixtures`,
			"--volume", `${checksPath}:/opt/analytics/checks:ro`,
			"spark-job", "/opt/analytics/checks/write-warehouse-fixture.py",
		);
		loadHistoricalBatch(compose);
		assert.equal(querySpark(compose, factQuery), expectedFact, "Historical fact");
		assert.equal(querySpark(compose, "SELECT COUNT(*) FROM medical_data_hub_olap.appointment_indicators"), "8", "Indicator view");
		assert.equal(
			querySpark(compose, "SELECT rejection_reason FROM parquet.`/warehouse/medical_data_hub_olap/quarantine/1/appointments`"),
			"Invalid appointment interval", "Quarantined appointment",
		);

		const before = querySpark(compose, repeatQuery);
		loadHistoricalBatch(compose);
		assert.equal(querySpark(compose, repeatQuery), before, "Facts and four indicators after repeating batch 1");
		console.log("Batch 1 repeat preserved the facts and all four indicators");

		runPython(`from pathlib import Path; Path(${JSON.stringify(target)}).touch(exist_ok=False)`);
		const scheduledRun = await startScheduledRun();
		await waitFor(() => {

			const state = airflow("tasks", "state", dagId, "publish_batch", scheduledRun);
			assert.notEqual(state, "failed", "Airflow publish task exhausted its retry");
			assert.notEqual(state, "upstream_failed", "Airflow publish task was blocked");

			return state === "up_for_retry";

		}, "Airflow publication retry");
		const interrupted = readPublication("2");
		assert.equal(interrupted.status, "publishing");
		assert.deepEqual(interrupted.partitions, { "2026-05-01": "complete", "2026-06-01": "pending" });
		assert.deepEqual(interrupted.appointment_counts, { read_count: 2, valid_count: 2, rejected_count: 0, applied_count: 1 });
		assert.throws(() => compose.run("up", "-d", "--wait", "--wait-timeout", "10", "spark-thrift"));
		assert.match(compose.read(["logs", "--no-color", "spark-thrift"]), /A warehouse publication is pending/);
		assert.throws(() => querySpark(compose, versionsQuery));

		runPython(`from pathlib import Path; Path(${JSON.stringify(target)}).unlink()`);
		await waitForRun(scheduledRun);
		assert.equal(querySpark(compose, versionsQuery), expectedVersions, "Recovered incremental facts");
		console.log(`Airflow scheduler completed ${scheduledRun}`);

		trigger("monthly-replay", "2026-05");
		await waitForRun("monthly-replay");
		const replay = readPublication("2026-05");
		assert.equal(replay.status, "complete", "Monthly replay was published");
		assert.equal(querySpark(compose, versionsQuery), expectedVersions, "Replayed month");
		console.log("Historical load, Airflow publication retry, and monthly replay verified");
		console.log(compose.read(["exec", "-T", "superset", "python", "-"],
			readFileSync(new URL("./verify-superset.py", import.meta.url), "utf8")));

	} finally {
		compose.run("down", "--volumes", "--rmi", "local");
	}

};

if(process.argv[2] === "--api") {

	const { verifyApiWarehouse } = await import("./verify-api-warehouse.ts");
	await test("API to warehouse", verifyApiWarehouse);

} else if(process.argv[2] === "--source") {

	const { verifySource } = await import("./verify-source.ts");
	await verifySource();

} else {
	await verifySyntheticWarehouse();
}
