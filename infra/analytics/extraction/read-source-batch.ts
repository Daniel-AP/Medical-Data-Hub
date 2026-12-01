import { Client } from "pg";
import type { Appointment, Clinic, Professional, Service, Specialty } from "../../../apps/api/src/generated/prisma/client.js";

type AppointmentRow = Pick<Appointment, "clinicId" | "appointmentId" | "professionalId" | "serviceId" |
	"createdAt" | "startAt" | "endAt" | "state" | "previousAppointmentId"> & { version: string };
type ClinicRow = Pick<Clinic, "clinicId" | "name" | "timeZone">;
type ProfessionalRow = Pick<Professional, "clinicId" | "professionalId" | "specialtyId">;
type ServiceRow = Pick<Service, "clinicId" | "serviceId" | "specialtyId" | "name" | "durationMinutes">;
type SpecialtyRow = Pick<Specialty, "clinicId" | "specialtyId" | "name">;

export const readSourceBatch = async (readerUrl: string, previousVersions?: ReadonlyMap<string, bigint>) => {

	const reader = new Client({ connectionString: readerUrl });
	try {

		await reader.connect();
		await reader.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
		const { rows: [{ snapshot }] } = await reader.query<{ snapshot: string }>("SELECT pg_current_snapshot()::text AS snapshot");
		const { rows } = await reader.query<AppointmentRow>(`
			SELECT clinic_id AS "clinicId", appointment_id AS "appointmentId", professional_id AS "professionalId",
			       service_id AS "serviceId", created_at AS "createdAt", start_at AS "startAt", end_at AS "endAt",
			       state, previous_appointment_id AS "previousAppointmentId", version::text AS version
			FROM public.appointments
		`);
		const { rows: clinics } = await reader.query<ClinicRow>(`
			SELECT clinic_id AS "clinicId", name, time_zone AS "timeZone" FROM public.clinics
		`);
		const { rows: professionals } = await reader.query<ProfessionalRow>(`
			SELECT clinic_id AS "clinicId", professional_id AS "professionalId", specialty_id AS "specialtyId"
			FROM public.professionals
		`);
		const { rows: services } = await reader.query<ServiceRow>(`
			SELECT clinic_id AS "clinicId", service_id AS "serviceId", specialty_id AS "specialtyId",
			       name, duration_minutes AS "durationMinutes"
			FROM public.services
		`);
		const { rows: specialties } = await reader.query<SpecialtyRow>(`
			SELECT clinic_id AS "clinicId", specialty_id AS "specialtyId", name FROM public.specialties
		`);
		await reader.query("COMMIT");

		const appointmentVersions = new Map<string, bigint>();
		const appointments: (Omit<AppointmentRow, "version"> & { version: bigint })[] = [];
		for(const row of rows) {

			const key = `${row.clinicId}:${row.appointmentId}`;
			const version = BigInt(row.version);
			const previousVersion = previousVersions?.get(key);
			appointmentVersions.set(key, version);
			if(previousVersion === undefined || version > previousVersion) {
				appointments.push({ ...row, version });
			}

		}

		return { snapshot, appointments, clinics, professionals, services, specialties, appointmentVersions };

	} finally {
		await reader.end();
	}

};
