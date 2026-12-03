import { createCompose } from "../compose.ts";

const jobPath = "/opt/analytics/warehouse";

export const loadHistoricalBatch = (compose: ReturnType<typeof createCompose>) => {

	const status = compose.read(["run", "--rm", "-T", "--no-deps", "--entrypoint", "python3", "spark-job", `${jobPath}/publication.py`]);
	const runStep = (step: string) => compose.run("run", "--rm", "-T", "spark-job", `${jobPath}/load-batch.py`, "historical", step);

	if(status === "complete") {
		console.log("Historical batch 1 is already applied");
	} else {

		if(status !== "publishing") {
			runStep("prepare");
			runStep("validate");
		}

		compose.run("stop", "superset", "spark-thrift");
		runStep("publish");

	}

	compose.run("up", "-d", "--wait", "spark-thrift", "superset");

};

if(import.meta.main) {
	const options = process.argv.slice(2);
	loadHistoricalBatch(createCompose(options.length ? options : ["-f", "docker-compose.yml", "-f", "docker-compose.analytics.yml"]));
}
