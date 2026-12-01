import { randomUUID } from "node:crypto";
import type { Client } from "pg";

export const createSourceFixture = async (writer: Client) => {

	const clinicId = randomUUID();
	const specialtyId = randomUUID();
	const professionalId = randomUUID();
	const serviceId = randomUUID();
	const userId = randomUUID();
	const patientId = randomUUID();
	const legacyId = randomUUID();
	const unchangedId = randomUUID();

	await writer.query("INSERT INTO public.clinics (clinic_id, name, time_zone) VALUES ($1, 'Test Clinic', 'America/Costa_Rica')", [clinicId]);
	await writer.query("INSERT INTO public.specialties (specialty_id, clinic_id, name) VALUES ($1, $2, 'Test Specialty')", [specialtyId, clinicId]);
	await writer.query(`
		INSERT INTO public.users (user_id, clinic_id, identity_id, role) VALUES ($1, $2, $3, 'healthcare_professional')
	`, [userId, clinicId, `synthetic-professional-${userId}`]);
	await writer.query(`
		INSERT INTO public.professionals (professional_id, clinic_id, user_id, specialty_id) VALUES ($1, $2, $3, $4)
	`, [professionalId, clinicId, userId, specialtyId]);
	await writer.query(`
		INSERT INTO public.services (service_id, clinic_id, specialty_id, name, duration_minutes)
		VALUES ($1, $2, $3, 'Original Service', 30)
	`, [serviceId, clinicId, specialtyId]);
	await writer.query(`
		INSERT INTO public.professional_services (clinic_id, professional_id, service_id) VALUES ($1, $2, $3)
	`, [clinicId, professionalId, serviceId]);
	await writer.query(`
		INSERT INTO public.patients (patient_id, clinic_id, identification, name, date_of_birth, email)
		VALUES ($1, $2, 'test-patient', 'Synthetic Patient', '2000-01-01', 'synthetic@example.invalid')
	`, [patientId, clinicId]);

	const appointmentReferences = [clinicId, professionalId, serviceId, patientId];
	await writer.query(`
		INSERT INTO public.appointments (clinic_id, professional_id, service_id, patient_id, appointment_id, start_at, end_at, created_at)
		VALUES
		    ($1, $2, $3, $4, $5, '2030-01-07 09:00-06', '2030-01-07 09:30-06', NULL),
		    ($1, $2, $3, $4, $6, '2030-01-07 10:00-06', '2030-01-07 10:30-06', DEFAULT)
	`, [...appointmentReferences, legacyId, unchangedId]);
	const insertAppointment = async (appointmentId: string) => {
		await writer.query(`
			INSERT INTO public.appointments (clinic_id, professional_id, service_id, patient_id, appointment_id, start_at, end_at)
			VALUES ($1, $2, $3, $4, $5, '2030-01-07 11:00-06', '2030-01-07 11:30-06')
		`, [...appointmentReferences, appointmentId]);
	};

	return { clinicId, specialtyId, professionalId, serviceId, legacyId, unchangedId, insertAppointment };

};
