import json
import re
from hashlib import sha256
from os import environ
from pathlib import Path
from uuid import UUID

import yaml
from flask import g
from werkzeug.security import check_password_hash, generate_password_hash

from superset.app import create_app
from superset.extensions import appbuilder, db, security_manager


assetPath = Path(__file__).with_name("assets")
clinicPermissions = {
	("can_read", "Chart"),
	("can_read", "Dashboard"),
	("can_read", "Dataset"),
	("can_read", "SecurityRestApi"),
	("can_read", "DashboardFilterStateRestApi"),
	("can_write", "DashboardFilterStateRestApi"),
	("can_read", "DashboardPermalinkRestApi"),
	("can_write", "DashboardPermalinkRestApi"),
	("can_dashboard", "Superset"),
	("can_welcome", "Superset"),
	("menu_access", "Dashboards"),
}


def saveAccount(username, password, role):

	user = security_manager.find_user(username=username)
	if user is None:
		return security_manager.add_user(username, username, "", f"{username}@example.invalid", role, password=password)

	user.active = True
	user.roles = [role]
	if not check_password_hash(user.password, password):
		user.password = generate_password_hash(password)

	return user


def saveRule(name, kind, clause, roles, tables):

	from superset.connectors.sqla.models import RowLevelSecurityFilter

	rule = db.session.query(RowLevelSecurityFilter).filter_by(name=name).one_or_none()
	if rule is None:
		rule = RowLevelSecurityFilter(name=name)
		db.session.add(rule)

	rule.filter_type = kind
	rule.group_key = "clinic"
	rule.clause = clause
	rule.roles = roles
	rule.tables = tables


def importDashboard():

	from superset.commands.dashboard.importers.v1 import ImportDashboardsCommand
	from superset.models.core import Database
	from superset.models.dashboard import Dashboard

	contents = {path.relative_to(assetPath).as_posix(): path.read_text(encoding="utf-8") for path in assetPath.rglob("*.yaml")}
	databaseAsset = yaml.safe_load(contents["databases/spark-sql.yaml"])
	existing = db.session.query(Database).filter_by(database_name=databaseAsset["database_name"]).one_or_none()
	if existing is not None:
		existing.uuid = UUID(databaseAsset["uuid"])
		db.session.flush()

	ImportDashboardsCommand(contents, overwrite=True).run()
	dashboard = db.session.query(Dashboard).filter_by(slug="medical-data-hub-olap").one()

	# Dashboard imports keep the configuration of charts that already exist.
	charts = {str(chart.uuid): chart for chart in dashboard.slices}
	for path in (assetPath/"charts").glob("*.yaml"):

		config = yaml.safe_load(path.read_text(encoding="utf-8"))
		temporalColumn = config["params"].get("granularity_sqla")
		if temporalColumn is None:
			continue

		chart = charts[config["uuid"]]
		params = json.loads(chart.params)
		params["granularity_sqla"] = temporalColumn
		chart.params = json.dumps(params)

		if chart.query_context:

			queryContext = json.loads(chart.query_context)
			for query in queryContext["queries"]:
				query["granularity"] = temporalColumn
			chart.query_context = json.dumps(queryContext)

	return dashboard


def initialize():

	password = environ.get("SUPERSET_EVALUATOR_PASSWORD")
	if not password:
		raise ValueError("Set SUPERSET_EVALUATOR_PASSWORD")

	accounts = json.loads(environ["SUPERSET_CLINIC_ACCOUNTS"])
	usernames = set()
	passwords = {password}
	for account in accounts:

		username = account["username"]
		if not re.fullmatch(r"clinic_[1-9][0-9]*", username) or username in usernames:
			raise ValueError("Configure unique clinic usernames as clinic_1 through clinic_n")
		if not account["password"] or account["password"] in passwords:
			raise ValueError("Configure a distinct password for each account")
		usernames.add(username)
		passwords.add(account["password"])
		account["clinicId"] = str(UUID(account["clinicId"]))

	appbuilder.add_permissions(update_perms=True)
	security_manager.sync_role_definitions()
	admin = security_manager.find_role("Admin")
	g.user = saveAccount("evaluator", password, admin)
	db.session.commit()
	dashboard = importDashboard()
	tables = list({chart.table for chart in dashboard.slices})
	permissions = [
		permission for permission in security_manager.find_role("Gamma").permissions
		if (permission.permission.name, permission.view_menu.name) in clinicPermissions
	]
	permissions.extend(security_manager.add_permission_view_menu("datasource_access", table.perm) for table in tables)

	roles = {}
	for account in accounts:

		clinicId = account["clinicId"]
		roleName = f"clinic_{clinicId}"
		role = security_manager.find_role(roleName) or security_manager.add_role(roleName)
		role.permissions = permissions
		key = sha256(clinicId.encode()).hexdigest()
		saveRule(roleName, "Regular", f"clinic_id = '{key}'", [role], tables)
		saveAccount(account["username"], account["password"], role)
		roles[roleName] = role

	for user in security_manager.get_all_users():
		if re.fullmatch(r"clinic_[1-9][0-9]*", user.username) and user.username not in usernames:
			user.active = False

	saveRule("clinic_default", "Base", "1 = 0", [admin], tables)
	dashboard.roles = [admin, *roles.values()]
	db.session.commit()


if __name__ == "__main__":
	with create_app().app_context():
		initialize()
