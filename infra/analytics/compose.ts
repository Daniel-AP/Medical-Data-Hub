import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../../", import.meta.url));

export const createCompose = (options: string[], env = process.env) => {

	const args = ["compose", ...options];
	const run = (...command: string[]) => execFileSync("docker", [...args, ...command], { cwd, env, stdio: "inherit" });
	const read = (command: string[], input?: string) => execFileSync("docker", [...args, ...command], {
		cwd, env, input, encoding: "utf8", stdio: ["pipe", "pipe", "inherit"],
	}).trim();

	return { run, read };

};

export const createTestCompose = (name: string, extraEnv: NodeJS.ProcessEnv = {}) => {

	const project = `mdh-${name}-${randomBytes(6).toString("hex")}`;
	const password = randomBytes(24).toString("hex");
	const secret = randomBytes(32).toString("hex");
	const evaluatorPassword = randomBytes(24).toString("hex");
	const compose = createCompose(["--project-name", project, "--env-file", ".env.example", "-f", "docker-compose.analytics.yml", "--profile", "jobs"], {
		...process.env, HIVE_METASTORE_DB_PASSWORD: password, SUPERSET_SECRET_KEY: secret,
		SUPERSET_EVALUATOR_PASSWORD: evaluatorPassword, SUPERSET_CLINIC_ACCOUNTS: "[]", ...extraEnv,
		AIRFLOW_PORT: "0", SUPERSET_PORT: "0",
	});
	const redact = (text: string) => text.replaceAll(password, "[redacted]").replaceAll(secret, "[redacted]").replaceAll(evaluatorPassword, "[redacted]");

	return { project, compose, redact };

};

export const querySpark = (compose: ReturnType<typeof createCompose>, query: string) => compose.read([
	"exec", "-T", "--env", "JAVA_TOOL_OPTIONS=-Duser.home=/tmp", "spark-thrift", "/opt/spark/bin/beeline",
	"-u", "jdbc:hive2://spark-thrift:10000/default", "-n", "spark",
	"--silent=true", "--showHeader=false", "--outputformat=tsv2", "-f", "/dev/stdin",
], `${query};\n`);
