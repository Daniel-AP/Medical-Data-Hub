import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createTestCompose, querySpark } from "../compose.ts";
import { loadBatch } from "../warehouse/load-batch.ts";
import { loadHistoricalBatch } from "../warehouse/load-historical-batch.ts";

const { project, compose } = createTestCompose("warehouse");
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
	ORDER BY a.source_appointment_id
`;
const expectedVersions = "5|2|2026-06-01|cancelled|Updated Service\n7|2|2026-05-01|reserved|Updated Service";
const target = "/warehouse/medical_data_hub_olap/fact_appointment/scheduled_month=2026-06-01";
const publication = "/warehouse/medical_data_hub_olap/publications/2.json";
const runPython = (code: string) => compose.read(["run", "--rm", "-T", "--no-deps", "--entrypoint", "python3", "spark-job", "-c", code]);

try {

	compose.run("build", "spark-job", "spark-thrift", "hive-metastore", "superset");
	compose.run(
		"run", "--rm", "-T", "--volume", `${project}_analytics-raw:/fixtures`,
		"--volume", `${fixture}:/opt/analytics/write-warehouse-fixture.py:ro`,
		"spark-job", "/opt/analytics/write-warehouse-fixture.py",
	);
	loadHistoricalBatch(compose);
	assert.equal(querySpark(compose, factQuery), expectedFact, "Historical fact");
	assert.equal(
		querySpark(compose, "SELECT rejection_reason FROM parquet.`/warehouse/medical_data_hub_olap/quarantine/1/appointments`"),
		"Invalid appointment interval", "Quarantined appointment",
	);

	loadHistoricalBatch(compose);
	assert.equal(querySpark(compose, factQuery), expectedFact, "Repeated historical load");

	runPython(`from pathlib import Path; Path(${JSON.stringify(target)}).touch()`);
	assert.throws(() => loadBatch(compose, "incremental"));
	const interrupted = JSON.parse(runPython(`from pathlib import Path; print(Path(${JSON.stringify(publication)}).read_text())`));
	assert.equal(interrupted.status, "publishing");
	assert.deepEqual(interrupted.partitions, { "2026-05-01": "complete", "2026-06-01": "pending" });
	assert.throws(() => compose.run("up", "--wait", "--wait-timeout", "20", "spark-thrift"));
	assert.throws(() => querySpark(compose, versionsQuery));

	runPython(`from pathlib import Path; Path(${JSON.stringify(target)}).unlink()`);
	loadBatch(compose, "incremental");
	assert.equal(querySpark(compose, versionsQuery), expectedVersions, "Recovered incremental facts");

	loadBatch(compose, "incremental", "2026-05");
	assert.equal(querySpark(compose, versionsQuery), expectedVersions, "Replayed month");
	console.log("Historical load, incremental recovery, and monthly replay verified");

} finally {
	compose.run("down", "--volumes", "--rmi", "local");
}
