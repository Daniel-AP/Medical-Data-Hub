import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { getTestComposeEnvironment } from "../../../scripts/test-compose.ts";
import { createCompose } from "../compose.ts";

const checksPath = fileURLToPath(new URL(".", import.meta.url));

export const verifySource = async () => {

	const { env } = await getTestComposeEnvironment();
	const database = "medical_data_hub";
	for(const test of ["verify-source-batch.ts", "verify-batch-publication.ts"]) {

		const project = `mdh-source-${randomBytes(6).toString("hex")}`;
		const postgresPassword = randomBytes(24).toString("hex");
		const readerPassword = randomBytes(24).toString("hex");
		const compose = createCompose(["--project-name", project, "--env-file", ".env.example", "-f", "compose.yaml"], {
			...env, POSTGRES_PASSWORD: postgresPassword, OLAP_READER_PASSWORD: readerPassword,
			HIVE_METASTORE_DB_PASSWORD: randomBytes(24).toString("hex"), SUPERSET_SECRET_KEY: randomBytes(32).toString("hex"),
			SOURCE_BATCH_TEST_DATABASE_URL: `postgresql://medical_data_hub_setup:${postgresPassword}@postgres:5432/${database}`,
			SOURCE_BATCH_TEST_READER_URL: `postgresql://medical_data_hub_olap_reader:${readerPassword}@postgres:5432/${database}`,
		});
		try {

			compose.run("--profile", "jobs", "build", "database-init", "extract-source-batch");
			compose.run("up", "--wait", "postgres");
			compose.run("run", "--rm", "-T", "--no-deps", "database-init", "sh", "-ec",
				"npx prisma migrate deploy --config prisma7.config.ts && npm run db:configure-api-login");
			compose.run("run", "--rm", "-T", "-e", "SOURCE_BATCH_TEST_DATABASE_URL", "-e", "SOURCE_BATCH_TEST_READER_URL",
				"--volume", `${checksPath}:/app/infra/analytics/checks:ro`,
				"extract-source-batch", "node", "--test", `infra/analytics/checks/${test}`);

		} finally {
			compose.run("down", "--volumes", "--rmi", "local");
		}

	}

};
