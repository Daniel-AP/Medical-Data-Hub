FROM apache/superset:6.1.0

USER root
RUN uv pip install "PyHive[hive_pure_sasl]==0.7.0"
ENV SUPERSET_CONFIG_PATH=/opt/analytics/superset/superset-config.py
COPY superset-config.py initialize-superset.py /opt/analytics/superset/
COPY assets /opt/analytics/superset/assets
USER superset
