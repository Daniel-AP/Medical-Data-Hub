import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createTestCompose, querySpark } from "../compose.ts";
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
`;
const expectedFact = "1|Test Clinic|Test Specialty|Test Service|2026-04-30|2026-05-01|2026-05-01|attended";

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
	console.log("Historical warehouse verified");

} finally {
	compose.run("down", "--volumes", "--rmi", "local");
}
