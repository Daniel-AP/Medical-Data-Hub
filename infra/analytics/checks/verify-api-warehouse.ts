import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { decodeJwt } from "jose";
import { getTestComposeEnvironment } from "../../../scripts/test-compose.ts";
import { signInTestUser } from "../../../scripts/test-keycloak.ts";
import { createCompose, querySpark } from "../compose.ts";
import { loadHistoricalBatch } from "../warehouse/load-historical-batch.ts";
import { createAirflow, dagId, waitFor } from "./airflow-runs.ts";

type CountRow = { scheduled_month: string | number; service_id: string; state: string; appointment_count: number };
type Appointment = { appointmentId: string };

const request = async <T>(url: string, status: number, token?: string, body?: unknown) => {

	const headers = new Headers({ Connection: "close" });
	if(token) { headers.set("Authorization", `Bearer ${token}`); }
	if(body) { headers.set("Content-Type", "application/json"); }
	const response = await fetch(url, {
		method: body ? "POST" : "GET", headers, signal: AbortSignal.timeout(90_000),
		body: body ? JSON.stringify(body) : undefined,
	}).catch((cause: unknown) => {
		throw new Error(`Request failed for ${new URL(url).pathname}`, { cause });
	});
	assert.equal(response.status, status, new URL(url).pathname);

	return await response.json() as T;

};

const bookingTimes = () => {

	const monday = new Date();
	monday.setUTCHours(14, 0, 0, 0);
	monday.setUTCDate(monday.getUTCDate()+21+(8-monday.getUTCDay())%7);

	return [0, 1, 2].map(hours => new Date(monday.getTime()+hours*3_600_000).toISOString());

};

export const verifyApiWarehouse = async (context: TestContext) => {

	const { env, issuer } = await getTestComposeEnvironment();
	const project = `mdh-api-warehouse-${randomUUID()}`;
	const evaluatorPassword = randomBytes(24).toString("hex");
	delete env.COMPOSE_PROFILES;
	const compose = createCompose(["--project-name", project, "--env-file", ".env.example", "-f", "compose.yaml"], {
		...env, API_HOST_PORT: "0", KEYCLOAK_PORT: env.KEYCLOAK_TEST_PORT, AIRFLOW_PORT: "0", SUPERSET_PORT: "0",
		OLAP_READER_PASSWORD: `${randomBytes(20).toString("hex")}%'`,
		HIVE_METASTORE_DB_PASSWORD: randomBytes(24).toString("hex"),
		SUPERSET_SECRET_KEY: randomBytes(32).toString("hex"), SUPERSET_EVALUATOR_PASSWORD: evaluatorPassword,
	});
	const airflow = createAirflow(compose);

	try {

		compose.run("up", "--build", "--wait", "--wait-timeout", "480");
		compose.run("--profile", "jobs", "build", "extract-source-batch", "spark-job");
		compose.run("run", "--rm", "-T", "extract-source-batch");
		loadHistoricalBatch(compose);

		const api = "http://"+compose.read(["port", "api", "3000"]);
		const superset = () => "http://"+compose.read(["port", "superset", "8088"])+"/api/v1";
		const signIn = () => signInTestUser(issuer, "reception", AbortSignal.timeout(60_000));
		const { access_token: token } = await signIn();
		const subject = decodeJwt(token).sub;
		assert.ok(subject, "Seeded receptionist identity");
		const [clinicId, patientId, professionalId, serviceId] = compose.read([
			"exec", "-T", "postgres", "sh", "-c",
			'exec psql -At -v ON_ERROR_STOP=1 -v identity="$1" -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
			"sh", subject,
		], `
			SELECT u.clinic_id, patient.patient_id, link.professional_id, service.service_id
			FROM public.users AS u
			JOIN public.patients AS patient ON patient.clinic_id = u.clinic_id AND patient.identification = 'DEMO-1'
			JOIN public.services AS service ON service.clinic_id = u.clinic_id AND service.duration_minutes = 30
			JOIN public.professional_services AS link ON link.clinic_id = u.clinic_id AND link.service_id = service.service_id
			WHERE u.identity_id = :'identity'
			ORDER BY link.professional_id
			LIMIT 1;
		`).split("|");
		assert.ok(clinicId && patientId && professionalId && serviceId, "Seeded booking setup");
		const serviceKey = createHash("sha256").update(`${clinicId}:${serviceId}`).digest("hex");
		const [cancelTime, originalTime, replacementTime] = bookingTimes();
		const month = cancelTime.slice(0, 7);

		const getEvaluatorToken = async () => (await request<{ access_token: string }>(superset()+"/security/login", 200, undefined, {
			username: "evaluator", password: evaluatorPassword, provider: "db",
		})).access_token;
		const dashboardPath = () => superset()+"/dashboard/medical-data-hub-olap";
		const evaluatorToken = await getEvaluatorToken();
		const { result: dashboard } = await request<{ result: { id: number; dashboard_title: string } }>(dashboardPath(), 200, evaluatorToken);
		assert.equal(dashboard.dashboard_title, "Medical Data Hub OLAP");
		const { result: charts } = await request<{ result: { id: number; slice_name: string }[] }>(
			`${superset()}/dashboard/${dashboard.id}/charts`, 200, evaluatorToken,
		);
		const countChart = charts.find(chart => chart.slice_name === "Appointments by month, service and state");
		assert.ok(countChart, "Appointment counts chart");

		const chartCounts = async (session: string) => {

			const { result: [result] } = await request<{ result: { data: CountRow[] }[] }>(
				`${superset()}/chart/${countChart.id}/data/`, 200, session,
			);
			const counts = { reserved: 0, cancelled: 0, rescheduled: 0 };
			for(const row of result.data) {
				if(row.service_id === serviceKey && new Date(row.scheduled_month).toISOString().startsWith(month) && Object.hasOwn(counts, row.state)) {
					counts[row.state as keyof typeof counts] = row.appointment_count;
				}
			}

			return counts;

		};

		const before = await chartCounts(evaluatorToken);
		const book = (startAt: string) => request<Appointment>(api+"/appointments", 201, token, { patientId, professionalId, serviceId, startAt });
		const cancelled = await book(cancelTime);
		const original = await book(originalTime);
		await waitFor(() => airflow.cli("dags", "list", "-o", "json").includes(dagId), "warehouse DAG");
		airflow.cli("dags", "unpause", dagId);
		airflow.trigger("api-create");
		await airflow.waitForRun("api-create");

		const facts = (...ids: string[]) => querySpark(compose, `
			SELECT concat_ws('|', source_appointment_id, state, CAST(version AS STRING), coalesce(source_previous_appointment_id, ''))
			FROM medical_data_hub_olap.fact_appointment
			WHERE source_appointment_id IN (${ids.map(id => `'${id}'`).join(", ")})
			ORDER BY source_appointment_id
		`).split("\n");
		assert.deepEqual(facts(cancelled.appointmentId, original.appointmentId),
			[`${cancelled.appointmentId}|reserved|1|`, `${original.appointmentId}|reserved|1|`].sort());
		assert.deepEqual(await chartCounts(await getEvaluatorToken()), { ...before, reserved: before.reserved+2 });

		const { access_token: changeToken } = await signIn();
		await request(api+`/appointments/${cancelled.appointmentId}/cancel`, 200, changeToken, { cancellationReason: "Synthetic cancellation" });
		const replacement = await request<Appointment>(api+`/appointments/${original.appointmentId}/reschedule`, 201, changeToken, {
			professionalId, startAt: replacementTime,
		});
		airflow.trigger("api-change");
		await airflow.waitForRun("api-change");

		const cancelledFact = `${cancelled.appointmentId}|cancelled|2|`;
		const rescheduledFacts = [
			`${original.appointmentId}|rescheduled|2|`,
			`${replacement.appointmentId}|reserved|1|${original.appointmentId}`,
		].sort();
		await context.test("API booking and cancellation reached the warehouse", () => {
			assert.deepEqual(facts(cancelled.appointmentId), [cancelledFact]);
		});
		await context.test("API rescheduling preserved both linked warehouse facts", () => {
			assert.deepEqual(facts(original.appointmentId, replacement.appointmentId), rescheduledFacts);
		});

		const after = { reserved: before.reserved+1, cancelled: before.cancelled+1, rescheduled: before.rescheduled+1 };
		assert.deepEqual(await chartCounts(await getEvaluatorToken()), after);

		compose.run("stop", "superset", "spark-thrift", "hive-metastore");
		compose.run("up", "--wait", "--wait-timeout", "300", "superset");
		const freshSession = await getEvaluatorToken();
		await request(dashboardPath(), 200, freshSession);
		assert.deepEqual(facts(cancelled.appointmentId, original.appointmentId, replacement.appointmentId),
			[cancelledFact, ...rescheduledFacts].sort());
		assert.deepEqual(await chartCounts(freshSession), after);
		console.log("Hive, Spark and Superset retained the facts and dashboard after restart");

	} catch(error) {
		compose.run("logs", "--tail", "30", "database-init", "keycloak", "superset", "spark-thrift");
		throw error;
	} finally {
		compose.run("--profile", "jobs", "down", "--volumes", "--rmi", "local");
	}

};
