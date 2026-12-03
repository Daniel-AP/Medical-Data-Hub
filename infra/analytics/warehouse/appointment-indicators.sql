-- Bind clinic_id, start_date and end_date with Spark SQL parameters
SELECT scheduled_month, service_id, service_name, state, COUNT(*) AS appointment_count
FROM medical_data_hub_olap.appointment_indicators
WHERE clinic_id = :clinic_id AND scheduled_date BETWEEN :start_date AND :end_date
GROUP BY scheduled_month, service_id, service_name, state
ORDER BY scheduled_month, service_name, service_id, state;

SELECT service_id, service_name,
	COUNT_IF(state = 'absent') / NULLIF(COUNT_IF(state IN ('attended', 'absent')), 0) AS no_show_rate
FROM medical_data_hub_olap.appointment_indicators
WHERE clinic_id = :clinic_id AND scheduled_date BETWEEN :start_date AND :end_date
GROUP BY service_id, service_name
ORDER BY service_name, service_id;

SELECT service_id, service_name,
	COUNT_IF(state = 'cancelled') / NULLIF(COUNT_IF(state IN ('reserved', 'attended', 'absent', 'cancelled')), 0) AS cancellation_rate
FROM medical_data_hub_olap.appointment_indicators
WHERE clinic_id = :clinic_id AND scheduled_date BETWEEN :start_date AND :end_date
GROUP BY service_id, service_name
ORDER BY service_name, service_id;

SELECT service_id, service_name,
	AVG(CASE WHEN state <> 'rescheduled' THEN lead_time_hours END) AS average_lead_time
FROM medical_data_hub_olap.appointment_indicators
WHERE clinic_id = :clinic_id AND scheduled_date BETWEEN :start_date AND :end_date
GROUP BY service_id, service_name
ORDER BY service_name, service_id;
