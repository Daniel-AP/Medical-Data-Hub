import json
import re
from datetime import datetime, timezone
from hashlib import sha256
from math import isclose
from os import environ

import requests

from superset.app import create_app
from superset.extensions import db, security_manager


origin = "http://127.0.0.1:8088"
api = f"{origin}/api/v1"


def request(session, method, path, expected=200, **options):

	response = session.request(method, f"{api}/{path}", timeout=90, **options)
	assert response.status_code == expected, (method, path, response.status_code, response.text[:600])

	return response.json()


def signIn(username, password):

	session = requests.Session()
	token = request(session, "POST", "security/login", json={
		"username": username, "password": password, "provider": "db",
	})["access_token"]
	session.headers["Authorization"] = f"Bearer {token}"
	session.headers["X-CSRFToken"] = request(session, "GET", "security/csrf_token/")["result"]

	return session


def openDashboard(account, slug):

	with requests.Session() as browser:
		login = browser.get(f"{origin}/login/", timeout=30)
		token = re.search(r'name="csrf_token"[^>]*value="([^"]+)"', login.text).group(1)
		path = f"/superset/dashboard/{slug}/"
		response = browser.post(f"{origin}/login/", params={"next": path}, data={
			"username": account["username"], "password": account["password"], "csrf_token": token,
		}, timeout=30)
		assert response.ok and response.url == f"{origin}{path}"


def chartData(session, chart):
	return request(session, "GET", f"chart/{chart.id}/data/")["result"][0]


def datasetQuery(session, table, columns, metrics=(), **query):
	return request(session, "POST", "chart/data", json={
		"datasource": {"type": "table", "id": table.id},
		"queries": [{"columns": columns, "metrics": list(metrics), "row_limit": 100, **query}],
		"result_format": "json",
		"result_type": "full",
	})["result"][0]["data"]


def month(value):
	if isinstance(value, (int, float)):
		return datetime.fromtimestamp(value/1000, timezone.utc).strftime("%Y-%m")

	return value[:7]


with create_app().app_context():

	from superset.models.dashboard import Dashboard

	dashboard = db.session.query(Dashboard).filter_by(slug="medical-data-hub-olap").one()
	charts = {chart.slice_name: chart for chart in dashboard.slices}
	countChart = charts["Appointments by month, service and state"]
	freshnessChart = charts["Last warehouse update"]
	indicators = countChart.table
	freshness = freshnessChart.table

	filters = json.loads(dashboard.json_metadata)["native_filter_configuration"]
	assert {item["name"] for item in filters} == {"Clinic ID", "Scheduled period"}
	assert all(item["scope"]["excluded"] == [freshnessChart.id] for item in filters)

	private = Dashboard(
		dashboard_title="Evaluator only",
		published=True,
		roles=[security_manager.find_role("Admin")],
		slices=[countChart],
	)
	db.session.add(private)
	db.session.commit()

	try:

		accounts = json.loads(environ["SUPERSET_CLINIC_ACCOUNTS"])
		clinic, other = [signIn(account["username"], account["password"]) for account in accounts]
		evaluator = signIn("evaluator", environ["SUPERSET_EVALUATOR_PASSWORD"])
		request(clinic, "GET", f"dashboard/{dashboard.id}")
		openDashboard(accounts[0], dashboard.slug)
		request(evaluator, "GET", f"dashboard/{private.id}")
		denied = clinic.get(f"{api}/dashboard/{private.id}", timeout=30)
		assert denied.status_code in (403, 404)

		first = chartData(clinic, countChart)
		second = chartData(other, countChart)
		expected = {
			("2026-05", "Updated Service", "attended", 1),
			("2026-05", "Updated Service", "absent", 1),
			("2026-05", "Updated Service", "reserved", 1),
			("2026-05", "Updated Service", "rescheduled", 1),
			("2026-05", "Reschedule Service", "rescheduled", 1),
			("2026-06", "Updated Service", "cancelled", 1),
		}
		assert {
			(month(row["scheduled_month"]), row["service_name"], row["state"], row["appointment_count"])
			for row in first["data"]
		} == expected
		assert [(row["service_name"], row["appointment_count"]) for row in second["data"]] == [("Other Service", 1)]
		cached = chartData(clinic, countChart)
		assert cached["is_cached"] and cached["data"] == first["data"]
		cached = chartData(other, countChart)
		assert cached["is_cached"] and cached["data"] == second["data"]

		for title, metric, expectedValue in [
			("No-show rate", "no_show_rate", 0.5),
			("Cancellation rate", "cancellation_rate", 0.25),
			("Average lead time (hours)", "average_lead_time", (25+8+769)/3),
		]:
			values = {row["service_name"]: row[metric] for row in chartData(clinic, charts[title])["data"]}
			assert values.keys() == {"Updated Service", "Reschedule Service"}, values
			assert isclose(values["Updated Service"], expectedValue), (title, values)
			assert values["Reschedule Service"] is None, (title, values)

		ownKey, otherKey = [sha256(account["clinicId"].encode()).hexdigest() for account in accounts]
		for table in (indicators, freshness):
			assert {row["clinic_id"] for row in datasetQuery(clinic, table, ["clinic_id"])} == {ownKey}
			assert {row["clinic_id"] for row in datasetQuery(other, table, ["clinic_id"])} == {otherKey}
			assert datasetQuery(clinic, table, ["clinic_id"], filters=[{"col": "clinic_id", "op": "==", "val": otherKey}]) == []

		assert datasetQuery(
			clinic, indicators, ["service_name"], ["appointment_count"],
			granularity="scheduled_date", time_range="2025-01-01 : 2025-02-01",
		) == []
		assert chartData(clinic, freshnessChart)["data"][0]["latest_completed_at"]
		request(clinic, "POST", "sqllab/execute/", expected=403, json={"sql": "SELECT 1"})
		request(clinic, "PUT", f"dataset/{indicators.id}", expected=403, json={"description": "Attempted edit"})
		print("Superset indicators, cache, freshness, and clinic isolation verified")

	finally:
		db.session.delete(private)
		db.session.commit()
