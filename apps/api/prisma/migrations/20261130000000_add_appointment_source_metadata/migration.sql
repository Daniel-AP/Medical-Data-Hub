BEGIN;

ALTER TABLE public.appointments
    ADD COLUMN created_at TIMESTAMPTZ(3),
    ADD COLUMN version BIGINT NOT NULL DEFAULT 1;

ALTER TABLE public.appointments ALTER COLUMN created_at SET DEFAULT clock_timestamp();

CREATE FUNCTION public.increment_appointment_version()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    NEW.version := OLD.version + 1;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.increment_appointment_version() FROM PUBLIC;

CREATE TRIGGER appointments_increment_version
    BEFORE UPDATE OF state ON public.appointments
    FOR EACH ROW
    WHEN (OLD.state IS DISTINCT FROM NEW.state)
    EXECUTE FUNCTION public.increment_appointment_version();

COMMIT;
