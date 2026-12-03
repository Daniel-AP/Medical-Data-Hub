FROM apache/hive:4.0.1 AS hive
FROM apache/spark:4.0.5-python3

USER root
RUN install -d -m 1777 /warehouse /raw
COPY --from=hive /opt/hive/lib/ /opt/hive-client/
COPY spark/spark-defaults.conf /opt/spark/conf/
COPY warehouse/load-batch.py warehouse/publication.py /opt/analytics/warehouse/
COPY warehouse/warehouse-views.sql /opt/analytics/warehouse/
USER spark
