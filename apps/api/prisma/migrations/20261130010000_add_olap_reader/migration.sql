BEGIN;

CREATE ROLE medical_data_hub_olap_reader LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE medical_data_hub_olap_reader SET timezone TO 'UTC';

GRANT USAGE ON SCHEMA public TO medical_data_hub_olap_reader;
GRANT SELECT (
    clinic_id, appointment_id, professional_id, service_id, created_at,
    start_at, end_at, state, previous_appointment_id, version
) ON public.appointments TO medical_data_hub_olap_reader;
GRANT SELECT (clinic_id, name, time_zone) ON public.clinics TO medical_data_hub_olap_reader;
GRANT SELECT (clinic_id, professional_id, specialty_id) ON public.professionals TO medical_data_hub_olap_reader;
GRANT SELECT (clinic_id, service_id, specialty_id, name, duration_minutes) ON public.services TO medical_data_hub_olap_reader;
GRANT SELECT (clinic_id, specialty_id, name) ON public.specialties TO medical_data_hub_olap_reader;

CREATE POLICY appointments_olap_select ON public.appointments
    FOR SELECT TO medical_data_hub_olap_reader USING (true);
CREATE POLICY clinics_olap_select ON public.clinics
    FOR SELECT TO medical_data_hub_olap_reader USING (true);
CREATE POLICY professionals_olap_select ON public.professionals
    FOR SELECT TO medical_data_hub_olap_reader USING (true);
CREATE POLICY services_olap_select ON public.services
    FOR SELECT TO medical_data_hub_olap_reader USING (true);
CREATE POLICY specialties_olap_select ON public.specialties
    FOR SELECT TO medical_data_hub_olap_reader USING (true);

COMMIT;
