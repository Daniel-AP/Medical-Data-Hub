import type { SchemaElement } from "hyparquet";
import { parquetWriteBuffer } from "hyparquet-writer";
import type { readSourceBatch } from "./read-source-batch.ts";

type SourceBatch = Awaited<ReturnType<typeof readSourceBatch>>;
export const sourceTables = ["appointments", "clinics", "professionals", "services", "specialties"] as const;
export type SourceTable = typeof sourceTables[number];

const parquetTypes = {
	string: { type: "BYTE_ARRAY", converted_type: "UTF8" },
	timestamp: { type: "INT64", converted_type: "TIMESTAMP_MILLIS" },
	integer: { type: "INT32" },
	long: { type: "INT64" },
} as const;

type Column<Row> = { name: string; property: keyof Row; type: keyof typeof parquetTypes; nullable: boolean };

const column = <Property extends string>(name: string, property: Property, type: keyof typeof parquetTypes = "string", nullable = false) => {
	return { name, property, type, nullable };
};

const sourceColumns: { [Table in SourceTable]: readonly Column<SourceBatch[Table][number]>[] } = {
	appointments: [
		column("clinic_id", "clinicId"),
		column("appointment_id", "appointmentId"),
		column("professional_id", "professionalId"),
		column("service_id", "serviceId"),
		column("created_at", "createdAt", "timestamp", true),
		column("start_at", "startAt", "timestamp"),
		column("end_at", "endAt", "timestamp"),
		column("state", "state"),
		column("previous_appointment_id", "previousAppointmentId", "string", true),
		column("version", "version", "long"),
	],
	clinics: [column("clinic_id", "clinicId"), column("name", "name"), column("time_zone", "timeZone")],
	professionals: [column("clinic_id", "clinicId"), column("professional_id", "professionalId"), column("specialty_id", "specialtyId")],
	services: [
		column("clinic_id", "clinicId"),
		column("service_id", "serviceId"),
		column("specialty_id", "specialtyId"),
		column("name", "name"),
		column("duration_minutes", "durationMinutes", "integer"),
	],
	specialties: [column("clinic_id", "clinicId"), column("specialty_id", "specialtyId"), column("name", "name")],
};

export const getParquetSchema = (table: SourceTable): SchemaElement[] => [
	{ name: table, num_children: sourceColumns[table].length },
	...sourceColumns[table].map(({ name, type, nullable }): SchemaElement => ({
		name, ...parquetTypes[type], repetition_type: nullable ? "OPTIONAL" : "REQUIRED",
	})),
];

export const encodeSourceTable = <Table extends SourceTable>(batch: SourceBatch, table: Table) => {

	const rows: readonly SourceBatch[Table][number][] = batch[table];
	const columns: readonly Column<SourceBatch[Table][number]>[] = sourceColumns[table];
	const schema = getParquetSchema(table);
	const columnData = columns.map(({ name, property }) => ({ name, data: rows.map((row) => row[property]) }));
	const data = Buffer.from(parquetWriteBuffer({ schema, columnData }));

	return { schema, data, rowCount: rows.length };

};
