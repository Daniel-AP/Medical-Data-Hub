import json
import sys
from datetime import date
from pathlib import Path


warehouseName = "medical_data_hub_olap"
warehousePath = Path("/warehouse")/warehouseName
publicationPath = warehousePath/"publications"
rawPath = Path("/raw")


def parseBatchId(value):
	if value.isascii() and value.isdecimal() and int(value) > 0:
		return int(value)

	if date.fromisoformat(f"{value}-01").isoformat() != f"{value}-01":
		raise ValueError(f"Invalid batch ID or month: {value}")

	return value


def stageDirectory(batchId):
	return warehousePath/"staging"/str(batchId)


def readPublication(batchId):
	path = publicationPath/f"{batchId}.json"
	if path.is_file():
		return json.loads(path.read_text(encoding="utf-8"))

	return {"status": "new"}


def writePublication(publication):

	publicationPath.mkdir(parents=True, exist_ok=True)
	path = publicationPath/f"{publication['batch_id']}.json"
	temporaryPath = path.with_suffix(".tmp")
	temporaryPath.write_text(json.dumps(publication, indent=2)+"\n", encoding="utf-8")
	temporaryPath.replace(path)


def listPublications():
	return [json.loads(path.read_text(encoding="utf-8")) for path in sorted(publicationPath.glob("*.json"))]


def pendingPublication():
	return next((record for record in listPublications() if record["status"] == "publishing"), None)


def completedBatchIds():
	return sorted(record["batch_id"] for record in listPublications() if record["status"] == "complete" and isinstance(record["batch_id"], int))


def planBatch(mode, month=None):

	if mode == "historical":
		return {"batch_id": 1, "mode": mode, "status": readPublication(1)["status"]}

	pending = pendingPublication()
	if pending:
		batchId = pending["batch_id"]
		return {"batch_id": batchId, "mode": "historical" if batchId == 1 else mode, "status": "publishing"}

	applied = completedBatchIds()
	if not applied:
		raise ValueError("Run the historical load first")
	if month is not None:
		batchId = parseBatchId(month)
		if not isinstance(batchId, str):
			raise ValueError("Enter a month in YYYY-MM format")
		return {"batch_id": batchId, "mode": mode, "status": "new"}

	batchId = applied[-1]+1
	if (rawPath/"checkpoints"/str(batchId)).is_file():
		return {"batch_id": batchId, "mode": mode, "status": readPublication(batchId)["status"]}

	if any(path.name.isdecimal() and int(path.name) > batchId for path in (rawPath/"batches").glob("*")):
		raise ValueError(f"Batch {batchId} is missing before a later source batch")

	return None


def beginPublication(batchId):

	publication = readPublication(batchId)
	if publication["status"] != "validated":
		raise ValueError(f"Validate batch {batchId} before publishing")
	publication["status"] = "publishing"
	writePublication(publication)


if __name__ == "__main__":

	command, *args = sys.argv[1:]
	if command == "pending":
		pending = pendingPublication()
		if pending:
			print(pending["batch_id"])
	elif command == "plan":
		print(json.dumps(planBatch(*args)))
	elif command == "read":
		print(json.dumps(readPublication(parseBatchId(args[0]))))
	elif command == "begin":
		beginPublication(parseBatchId(args[0]))
