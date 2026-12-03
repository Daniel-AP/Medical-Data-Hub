import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createTestCompose, querySpark } from "../compose.ts";

const { project, compose, redact } = createTestCompose("catalog");
const fixture = fileURLToPath(new URL("./write-catalog-probe.py", import.meta.url));
const query = "SELECT marker FROM default.catalog_probe";
const supersetProbe = `
from sqlalchemy import text
from superset.app import create_app
from superset.extensions import db

with create_app().app_context():
	from superset.models.core import Database

	database = db.session.query(Database).filter_by(database_name="Spark SQL").one()
	with database.get_sqla_engine() as engine, engine.connect() as connection:
		result = connection.execute(text(${JSON.stringify(query)})).scalar_one()

if result != 42:
	raise SystemExit(f"Expected Superset to return 42, got {result}")
print(f"Superset returned {result} through PyHive")
`;

try {

	console.log(`Compose project: ${project}`);
	compose.run("config", "--quiet");
	compose.run("build", "spark-thrift", "spark-job", "hive-metastore", "superset");
	compose.run("up", "--wait", "--wait-timeout", "300", "spark-thrift", "superset");
	compose.run(
		"run", "--rm", "-T", "--no-deps", "--volume", `${fixture}:/opt/analytics/write-catalog-probe.py:ro`,
		"spark-job", "/opt/analytics/write-catalog-probe.py",
	);
	assert.ok(compose.read(["exec", "-T", "spark-thrift", "find", "/warehouse/catalog_probe", "-name", "*.parquet"]));
	assert.equal(querySpark(compose, query), "42", "Beeline marker");
	console.log("Beeline returned 42");
	compose.run("exec", "-T", "superset", "python", "-c", supersetProbe);

} catch(error) {

	try {
		compose.run("ps", "--all");
		console.error(redact(compose.read(["logs", "--tail", "40", "--no-color"])));
	} finally {
		throw error;
	}

} finally {
	compose.run("down", "--volumes", "--rmi", "local");
}
