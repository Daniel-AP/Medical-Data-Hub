import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
import type { createCompose } from "../compose.ts";

export const dagId = "medical_data_hub_olap";
type AirflowRun = { run_id: string; state: string; run_after: string };

export const waitFor = async (check: () => boolean, label: string) => {

	const deadline = Date.now()+900_000;
	while(Date.now() < deadline) {
		if(check()) { return; }
		await setTimeout(5_000);
	}
	assert.fail(`Timed out waiting for ${label}`);

};

export const createAirflow = (compose: ReturnType<typeof createCompose>) => {

	const cli = (...args: string[]) => compose.read(["exec", "-T", "-e", "AIRFLOW__LOGGING__LOGGING_LEVEL=ERROR", "airflow", "airflow", ...args]);
	const trigger = (runId: string, scheduledMonth: string | null = null) => cli(
		"dags", "trigger", dagId, "-r", runId, "-c", JSON.stringify({ scheduled_month: scheduledMonth }),
	);
	const listRuns = () => JSON.parse(cli("dags", "list-runs", dagId, "-o", "json")) as AirflowRun[];
	const waitForRun = (runId: string) => waitFor(() => {

		const state = listRuns().find(run => run.run_id === runId)?.state;
		assert.notEqual(state, "failed", `Airflow run ${runId} failed`);

		return state === "success";

	}, runId);

	return { cli, trigger, listRuns, waitForRun };

};
