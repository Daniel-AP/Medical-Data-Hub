import json
from datetime import timedelta
from logging import getLogger
from subprocess import PIPE, run
from time import monotonic

from airflow.sdk import DAG, Param, get_current_context, task
from airflow.timetables.trigger import CronTriggerTimetable


log = getLogger(__name__)
jobPath = "/opt/analytics/warehouse"
composeFile = "/opt/medical-data-hub/docker-compose.analytics.yml"
timeZone = "America/Costa_Rica"


def compose(*args, capture=False):

	started = monotonic()
	command = ["docker", "compose", "-f", composeFile, "--profile", "jobs", *args]
	result = run(command, stdout=PIPE if capture else None, text=True)
	status = "failed" if result.returncode else "success"
	log.info("compose=%s status=%s elapsed_seconds=%.2f", args[0], status, monotonic()-started)
	result.check_returncode()

	return result.stdout


def publication(*args):
	return compose("run", "--rm", "-T", "--no-deps", "--entrypoint", "python3", "spark-job",
		f"{jobPath}/publication.py", *args, capture=True)


def runStep(plan, step):
	compose("run", "--rm", "-T", "spark-job", f"{jobPath}/load-batch.py", plan["mode"], step, str(plan["batch_id"]))


with DAG(
	"medical_data_hub_olap",
	schedule=CronTriggerTimetable("0 3 * * *", timezone=timeZone, run_immediately=timedelta(0)),
	catchup=False,
	max_active_runs=1,
	is_paused_upon_creation=True,
	default_args={"retries": 1, "retry_delay": timedelta(minutes=1)},
	params={"scheduled_month": Param(None, type=["null", "string"], pattern=r"^(?:[0-9]{4}-(?:0[1-9]|1[0-2]))?$")},
) as dag:

	@task(task_id="extract_batch")
	def extractBatch():

		month = get_current_context()["params"]["scheduled_month"]
		request = ["incremental", month] if month else ["incremental"]
		plan = json.loads(publication("plan", *request))
		if plan is None:
			compose("run", "--rm", "-T", "extract-source-batch")
			plan = json.loads(publication("plan", *request))

		log.info("batch=%s status=%s", plan["batch_id"], plan["status"])

		return plan

	@task(task_id="prepare_batch")
	def prepareBatch(plan):

		log.info("batch=%s step=prepare", plan["batch_id"])
		if plan["status"] != "publishing":
			runStep(plan, "prepare")

		return plan

	@task(task_id="validate_batch")
	def validateBatch(plan):

		log.info("batch=%s step=validate", plan["batch_id"])
		if plan["status"] != "publishing":
			runStep(plan, "validate")

		return plan

	@task(task_id="publish_batch")
	def publishBatch(plan):

		started = monotonic()
		batchId = str(plan["batch_id"])
		record = json.loads(publication("read", batchId))
		log.info("batch=%s step=publish status=%s", batchId, record["status"])
		if record["status"] != "complete":
			if record["status"] == "validated":
				publication("begin", batchId)
			compose("stop", "superset", "spark-thrift")
			runStep(plan, "publish")

		compose("up", "-d", "--wait", "--no-build", "--no-recreate", "spark-thrift", "superset")
		counts = " ".join(f"{name}={count}" for name, count in record.get("appointment_counts", {}).items())
		log.info("batch=%s status=complete elapsed_seconds=%.2f %s", batchId, monotonic()-started, counts)

	publishBatch(validateBatch(prepareBatch(extractBatch())))
