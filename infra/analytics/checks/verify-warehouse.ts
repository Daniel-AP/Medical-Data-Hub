import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createTestCompose, querySpark } from "../compose.ts";
import { loadHistoricalBatch } from "../warehouse/load-historical-batch.ts";

const clinicAccounts = ["1", "8"].map((suffix, index) => ({
	username: `clinic_${index+1}`,
	clinicId: `00000000-0000-0000-0000-00000000000${suffix}`,
	password: randomBytes(24).toString("hex"),
}));
const { project, compose } = createTestCompose("warehouse", {
	SUPERSET_CLINIC_ACCOUNTS: JSON.stringify(clinicAccounts),
});
const fixture = fileURLToPath(new URL("./write-warehouse-fixture.py", import.meta.url));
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
const dagId = "medical_data_hub_olap";
const airflow = (...args: string[]) => compose.read(["exec", "-T", "-e", "AIRFLOW__LOGGING__LOGGING_LEVEL=ERROR", "airflow", "airflow", ...args]);
const waitFor = async (check: () => boolean, label: string) => {

	const deadline = Date.now()+480_000;
	while(Date.now() < deadline) {
		if(check()) { return; }
		await setTimeout(5_000);
	}
	assert.fail(`Timed out waiting for ${label}`);

};
const trigger = (runId: string, scheduledMonth: string | null) => airflow(
	"dags", "trigger", dagId, "-r", runId, "-c", JSON.stringify({ scheduled_month: scheduledMonth }),
);
const waitForRun = (runId: string) => waitFor(() => {

	const runs = JSON.parse(airflow("dags", "list-runs", dagId, "-o", "json")) as { run_id: string; state: string }[];
	const state = runs.find(run => run.run_id === runId)?.state;
	assert.notEqual(state, "failed", `Airflow run ${runId} failed`);

	return state === "success";

}, runId);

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
		"--volume", `${fixture}:/opt/analytics/write-warehouse-fixture.py:ro`,
		"spark-job", "/opt/analytics/write-warehouse-fixture.py",
	);
	loadHistoricalBatch(compose);
	assert.equal(querySpark(compose, factQuery), expectedFact, "Historical fact");
	assert.equal(querySpark(compose, "SELECT COUNT(*) FROM medical_data_hub_olap.appointment_indicators"), "6", "Indicator view");
	assert.equal(
		querySpark(compose, "SELECT rejection_reason FROM parquet.`/warehouse/medical_data_hub_olap/quarantine/1/appointments`"),
		"Invalid appointment interval", "Quarantined appointment",
	);

	loadHistoricalBatch(compose);
	assert.equal(querySpark(compose, factQuery), expectedFact, "Repeated historical load");

	runPython(`from pathlib import Path; Path(${JSON.stringify(target)}).touch()`);
	airflow("dags", "unpause", dagId);
	trigger("incremental", null);
	await waitFor(() => {

		const state = airflow("tasks", "state", dagId, "publish_batch", "incremental");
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
	await waitForRun("incremental");
	assert.equal(querySpark(compose, versionsQuery), expectedVersions, "Recovered incremental facts");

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
