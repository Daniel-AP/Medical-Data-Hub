import { prisma } from "../src/database/prisma-client.js";

try {

	const apiDatabaseUrl = process.env.API_DATABASE_URL;
	if(!process.env.DATABASE_URL || !apiDatabaseUrl) {
		throw new Error("DATABASE_URL and API_DATABASE_URL are required");
	}

	const { username, password } = new URL(apiDatabaseUrl);
	const hasApiCredentials = decodeURIComponent(username) === "medical_data_hub_api" && password.length > 0;
	if(!hasApiCredentials) {
		throw new Error("API_DATABASE_URL must contain the API login and its password");
	}

	const logins = [["medical_data_hub_api", decodeURIComponent(password)]];
	const readerPassword = process.env.OLAP_READER_PASSWORD;
	if(readerPassword) {
		logins.push(["medical_data_hub_olap_reader", readerPassword]);
	}

	await prisma.$transaction(async (tx) => {

		for(const [login, loginPassword] of logins) {

			await tx.$executeRaw`
				SELECT set_config('app.database_login', ${login}, true),
					set_config('app.database_login_password', ${loginPassword}, true)
			`;
			await tx.$executeRaw`
				DO $setup$
				BEGIN
					EXECUTE format(
						'ALTER ROLE %I PASSWORD %L',
						current_setting('app.database_login'),
						current_setting('app.database_login_password')
					);
				END
				$setup$;
			`;

		}

	});
	console.log("Database logins configured.");

} catch {
	console.error("Database login configuration failed.");
	process.exitCode = 1;
} finally {
	await prisma.$disconnect();
}
