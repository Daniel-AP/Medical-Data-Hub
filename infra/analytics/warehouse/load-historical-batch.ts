import { createCompose } from "../compose.ts";
import { loadBatch } from "./load-batch.ts";

export const loadHistoricalBatch = (compose: ReturnType<typeof createCompose>) => loadBatch(compose, "historical");

if(import.meta.main) {
	const options = process.argv.slice(2);
	loadHistoricalBatch(createCompose(options));
}
