import json
from pathlib import Path


batchId = 1
warehouseName = "medical_data_hub_olap"
warehousePath = Path("/warehouse")/warehouseName
publicationPath = warehousePath/"publications"/f"{batchId}.json"
stagePath = warehousePath/"staging"/str(batchId)


def readPublication():
	if publicationPath.is_file():
		return json.loads(publicationPath.read_text(encoding="utf-8"))

	return {"status": "new"}


def writePublication(publication):

	publicationPath.parent.mkdir(parents=True, exist_ok=True)
	temporaryPath = publicationPath.with_suffix(".tmp")
	temporaryPath.write_text(json.dumps(publication, indent=2)+"\n", encoding="utf-8")
	temporaryPath.replace(publicationPath)


if __name__ == "__main__":
	print(readPublication()["status"])
