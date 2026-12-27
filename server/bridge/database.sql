-- Runs once as the initial administrator. Synapse gets no superuser or role creation rights.
DO $$
BEGIN
    EXECUTE format('CREATE ROLE synapse LOGIN PASSWORD %L', pg_read_file('/pgsecret/password'));
END
$$;
CREATE DATABASE synapse OWNER synapse ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0;
REVOKE ALL ON DATABASE synapse FROM PUBLIC;
