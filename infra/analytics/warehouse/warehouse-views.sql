CREATE TABLE IF NOT EXISTS medical_data_hub_olap.publication_log (
	status STRING,
	completed_at STRING
)
USING JSON
OPTIONS (multiLine 'true', pathGlobFilter '*.json')
LOCATION 'file:/warehouse/medical_data_hub_olap/publications';

CREATE VIEW IF NOT EXISTS medical_data_hub_olap.appointment_indicators AS
SELECT
	fact.clinic_id,
	clinic.clinic_name,
	fact.service_id,
	service.service_name,
	day.calendar_date AS scheduled_date,
	fact.scheduled_month,
	fact.state,
	TIMESTAMPDIFF(MICROSECOND, fact.created_at, fact.scheduled_start_at) / 3600000000.0 AS lead_time_hours
FROM medical_data_hub_olap.fact_appointment AS fact
JOIN medical_data_hub_olap.dim_clinic AS clinic USING (clinic_id)
JOIN medical_data_hub_olap.dim_service AS service USING (service_id)
JOIN medical_data_hub_olap.dim_date AS day ON fact.scheduled_date_id = day.date_id;

CREATE VIEW IF NOT EXISTS medical_data_hub_olap.warehouse_load_status AS
SELECT clinic.clinic_id, latest.completed_at
FROM medical_data_hub_olap.dim_clinic AS clinic
CROSS JOIN (
	SELECT MAX(CAST(completed_at AS TIMESTAMP)) AS completed_at
	FROM medical_data_hub_olap.publication_log
) AS latest;
