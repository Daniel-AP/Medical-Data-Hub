import { createCompose } from "../compose.ts";

type Mode = "historical" | "incremental";
type BatchPlan = { batch_id: number | string; mode: Mode; status: string };

const jobPath = "/opt/analytics/warehouse";
const composeFiles = ["-f", "docker-compose.yml", "-f", "docker-compose.analytics.yml"];

export const loadBatch = (compose: ReturnType<typeof createCompose>, mode: Mode, month?: string) => {

	const publication = ["run", "--rm", "-T", "--no-deps", "--entrypoint", "python3", "spark-job", `${jobPath}/publication.py`];
	const request = month === undefined ? [mode] : [mode, month];
	const plan = JSON.parse(compose.read([...publication, "plan", ...request])) as BatchPlan | null;
	if(!plan) {
		console.log("No incremental batches are ready");
		return;
	}

	if(plan.status === "complete") {

		console.log(`Batch ${plan.batch_id} is already applied`);
		if(!compose.read([...publication, "pending"])) {
			compose.run("up", "-d", "--wait", "spark-thrift", "superset");
		}

		return;

	}

	const batchId = String(plan.batch_id);
	const runStep = (step: string) => compose.run("run", "--rm", "-T", "spark-job", `${jobPath}/load-batch.py`, plan.mode, step, batchId);
	if(plan.status !== "publishing") {
		runStep("prepare");
		runStep("validate");
		compose.run(...publication, "begin", batchId);
	}

	compose.run("stop", "superset", "spark-thrift");
	runStep("publish");
	compose.run("up", "-d", "--wait", "spark-thrift", "superset");

};

if(import.meta.main) {

	const [mode, ...options] = process.argv.slice(2);
	if(mode !== "historical" && mode !== "incremental") {
		throw new Error("Choose a load mode: historical or incremental");
	}

	let month: string | undefined;
	if(options[0] === "--scheduled-month") {
		month = options[1];
		if(mode !== "incremental" || !month) {
			throw new Error("Use --scheduled-month YYYY-MM with incremental mode");
		}
		options.splice(0, 2);
	}

	loadBatch(createCompose(options.length ? options : composeFiles), mode, month);

}
