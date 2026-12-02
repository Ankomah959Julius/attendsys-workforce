BEGIN;

CREATE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    NEW.updated_at = pg_catalog.now();
    RETURN NEW;
END;
$$;

CREATE TABLE public.workplaces (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    manager_user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE RESTRICT,
    name TEXT NOT NULL,
    address TEXT,
    time_zone TEXT NOT NULL DEFAULT 'UTC',
    latitude NUMERIC(9, 6) NOT NULL,
    longitude NUMERIC(9, 6) NOT NULL,
    attendance_radius_meters INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT workplaces_name_not_blank CHECK (length(trim(name)) > 0),
    CONSTRAINT workplaces_latitude_valid CHECK (latitude BETWEEN -90 AND 90),
    CONSTRAINT workplaces_longitude_valid CHECK (longitude BETWEEN -180 AND 180),
    CONSTRAINT workplaces_radius_positive CHECK (attendance_radius_meters > 0)
);

CREATE TABLE public.employees (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workplace_id UUID NOT NULL REFERENCES public.workplaces(id) ON DELETE RESTRICT,
    auth_user_id UUID UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
    employee_number TEXT NOT NULL,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT,
    employment_status TEXT NOT NULL DEFAULT 'active',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT employees_number_not_blank CHECK (length(trim(employee_number)) > 0),
    CONSTRAINT employees_first_name_not_blank CHECK (length(trim(first_name)) > 0),
    CONSTRAINT employees_last_name_not_blank CHECK (length(trim(last_name)) > 0),
    CONSTRAINT employees_email_not_blank CHECK (length(trim(email)) > 0),
    CONSTRAINT employees_status_valid
        CHECK (employment_status IN ('active', 'inactive', 'terminated')),
    CONSTRAINT employees_workplace_number_unique UNIQUE (workplace_id, employee_number),
    CONSTRAINT employees_id_workplace_unique UNIQUE (id, workplace_id)
);

CREATE UNIQUE INDEX employees_email_unique
    ON public.employees (lower(email));

CREATE TABLE public.attendance_records (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL,
    workplace_id UUID NOT NULL,
    clock_in_at TIMESTAMPTZ NOT NULL,
    clock_in_latitude NUMERIC(9, 6) NOT NULL,
    clock_in_longitude NUMERIC(9, 6) NOT NULL,
    clock_in_distance_meters NUMERIC(10, 2) NOT NULL,
    clock_out_at TIMESTAMPTZ,
    clock_out_latitude NUMERIC(9, 6),
    clock_out_longitude NUMERIC(9, 6),
    clock_out_distance_meters NUMERIC(10, 2),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT attendance_employee_workplace_fkey
        FOREIGN KEY (employee_id, workplace_id)
        REFERENCES public.employees(id, workplace_id) ON DELETE RESTRICT,
    CONSTRAINT attendance_clock_order
        CHECK (clock_out_at IS NULL OR clock_out_at > clock_in_at),
    CONSTRAINT attendance_clock_in_location_valid
        CHECK (
            clock_in_latitude BETWEEN -90 AND 90
            AND clock_in_longitude BETWEEN -180 AND 180
            AND clock_in_distance_meters >= 0
        ),
    CONSTRAINT attendance_clock_out_location_valid
        CHECK (
            (clock_out_at IS NULL
                AND clock_out_latitude IS NULL
                AND clock_out_longitude IS NULL
                AND clock_out_distance_meters IS NULL)
            OR (clock_out_at IS NOT NULL
                AND clock_out_latitude IS NOT NULL
                AND clock_out_longitude IS NOT NULL
                AND clock_out_distance_meters IS NOT NULL
                AND clock_out_latitude BETWEEN -90 AND 90
                AND clock_out_longitude BETWEEN -180 AND 180
                AND clock_out_distance_meters >= 0)
        )
);

CREATE UNIQUE INDEX attendance_one_open_session_per_employee_idx
    ON public.attendance_records(employee_id)
    WHERE clock_out_at IS NULL;

CREATE INDEX attendance_workplace_clock_in_idx
    ON public.attendance_records(workplace_id, clock_in_at DESC);

CREATE INDEX attendance_employee_clock_in_idx
    ON public.attendance_records(employee_id, clock_in_at DESC);

CREATE FUNCTION public.is_workplace_manager(p_workplace_id UUID)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.workplaces AS w
        WHERE w.id = p_workplace_id
          AND w.manager_user_id = (SELECT auth.uid())
    );
$$;

CREATE FUNCTION public.is_workplace_employee(p_workplace_id UUID)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.employees AS e
        WHERE e.workplace_id = p_workplace_id
          AND e.auth_user_id = (SELECT auth.uid())
          AND e.employment_status = 'active'
    );
$$;

CREATE FUNCTION public.is_attendance_owner(p_employee_id UUID)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.employees AS e
        WHERE e.id = p_employee_id
          AND e.auth_user_id = (SELECT auth.uid())
    );
$$;

CREATE FUNCTION public.link_employee_account()
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_email TEXT;
    v_employee_id UUID;
BEGIN
    SELECT u.email
    INTO v_email
    FROM auth.users AS u
    WHERE u.id = (SELECT auth.uid())
      AND u.email_confirmed_at IS NOT NULL;

    IF v_email IS NULL THEN
        RAISE EXCEPTION 'A confirmed email address is required to link an employee account'
            USING ERRCODE = '42501';
    END IF;

    UPDATE public.employees AS e
    SET auth_user_id = (SELECT auth.uid())
    WHERE lower(e.email) = lower(v_email)
      AND e.auth_user_id IS NULL
      AND e.employment_status = 'active'
    RETURNING e.id INTO v_employee_id;

    IF v_employee_id IS NULL THEN
        SELECT e.id
        INTO v_employee_id
        FROM public.employees AS e
        WHERE e.auth_user_id = (SELECT auth.uid())
          AND e.employment_status = 'active';
    END IF;

    IF v_employee_id IS NULL THEN
        RAISE EXCEPTION 'No active employee record matches the signed-in email address'
            USING ERRCODE = 'P0002';
    END IF;

    RETURN v_employee_id;
END;
$$;

CREATE FUNCTION public.clock_in(p_latitude NUMERIC, p_longitude NUMERIC)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_employee_id UUID;
    v_workplace_id UUID;
    v_workplace_latitude NUMERIC;
    v_workplace_longitude NUMERIC;
    v_radius_meters INTEGER;
    v_a DOUBLE PRECISION;
    v_distance_meters DOUBLE PRECISION;
    v_attendance_id UUID;
BEGIN
    IF p_latitude IS NULL OR p_longitude IS NULL
       OR p_latitude NOT BETWEEN -90 AND 90
       OR p_longitude NOT BETWEEN -180 AND 180 THEN
        RAISE EXCEPTION 'Valid GPS coordinates are required'
            USING ERRCODE = '22023';
    END IF;

    SELECT e.id, w.id, w.latitude, w.longitude, w.attendance_radius_meters
    INTO v_employee_id, v_workplace_id, v_workplace_latitude,
         v_workplace_longitude, v_radius_meters
    FROM public.employees AS e
    JOIN public.workplaces AS w ON w.id = e.workplace_id
    WHERE e.auth_user_id = (SELECT auth.uid())
      AND e.employment_status = 'active';

    IF v_employee_id IS NULL THEN
        RAISE EXCEPTION 'No active employee account is linked to this user'
            USING ERRCODE = '42501';
    END IF;

    v_a :=
        pg_catalog.power(pg_catalog.sin(pg_catalog.radians(
            p_latitude::DOUBLE PRECISION - v_workplace_latitude::DOUBLE PRECISION
        ) / 2), 2)
        + pg_catalog.cos(pg_catalog.radians(v_workplace_latitude::DOUBLE PRECISION))
        * pg_catalog.cos(pg_catalog.radians(p_latitude::DOUBLE PRECISION))
        * pg_catalog.power(pg_catalog.sin(pg_catalog.radians(
            p_longitude::DOUBLE PRECISION - v_workplace_longitude::DOUBLE PRECISION
        ) / 2), 2);
    v_distance_meters := 2 * 6371008.8 * pg_catalog.asin(
        pg_catalog.sqrt(LEAST(1.0, GREATEST(0.0, v_a)))
    );

    IF v_distance_meters > v_radius_meters THEN
        RAISE EXCEPTION 'You are outside the workplace attendance radius'
            USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.attendance_records (
        employee_id,
        workplace_id,
        clock_in_at,
        clock_in_latitude,
        clock_in_longitude,
        clock_in_distance_meters
    )
    VALUES (
        v_employee_id,
        v_workplace_id,
        pg_catalog.clock_timestamp(),
        p_latitude,
        p_longitude,
        v_distance_meters
    )
    RETURNING id INTO v_attendance_id;

    RETURN v_attendance_id;
END;
$$;

CREATE FUNCTION public.clock_out(p_latitude NUMERIC, p_longitude NUMERIC)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_employee_id UUID;
    v_workplace_id UUID;
    v_workplace_latitude NUMERIC;
    v_workplace_longitude NUMERIC;
    v_radius_meters INTEGER;
    v_attendance_id UUID;
    v_a DOUBLE PRECISION;
    v_distance_meters DOUBLE PRECISION;
BEGIN
    IF p_latitude IS NULL OR p_longitude IS NULL
       OR p_latitude NOT BETWEEN -90 AND 90
       OR p_longitude NOT BETWEEN -180 AND 180 THEN
        RAISE EXCEPTION 'Valid GPS coordinates are required'
            USING ERRCODE = '22023';
    END IF;

    SELECT e.id, w.id, w.latitude, w.longitude, w.attendance_radius_meters
    INTO v_employee_id, v_workplace_id, v_workplace_latitude,
         v_workplace_longitude, v_radius_meters
    FROM public.employees AS e
    JOIN public.workplaces AS w ON w.id = e.workplace_id
    WHERE e.auth_user_id = (SELECT auth.uid())
      AND e.employment_status = 'active';

    IF v_employee_id IS NULL THEN
        RAISE EXCEPTION 'No active employee account is linked to this user'
            USING ERRCODE = '42501';
    END IF;

    SELECT a.id
    INTO v_attendance_id
    FROM public.attendance_records AS a
    WHERE a.employee_id = v_employee_id
      AND a.clock_out_at IS NULL
    FOR UPDATE;

    IF v_attendance_id IS NULL THEN
        RAISE EXCEPTION 'There is no open attendance record to clock out'
            USING ERRCODE = 'P0002';
    END IF;

    v_a :=
        pg_catalog.power(pg_catalog.sin(pg_catalog.radians(
            p_latitude::DOUBLE PRECISION - v_workplace_latitude::DOUBLE PRECISION
        ) / 2), 2)
        + pg_catalog.cos(pg_catalog.radians(v_workplace_latitude::DOUBLE PRECISION))
        * pg_catalog.cos(pg_catalog.radians(p_latitude::DOUBLE PRECISION))
        * pg_catalog.power(pg_catalog.sin(pg_catalog.radians(
            p_longitude::DOUBLE PRECISION - v_workplace_longitude::DOUBLE PRECISION
        ) / 2), 2);
    v_distance_meters := 2 * 6371008.8 * pg_catalog.asin(
        pg_catalog.sqrt(LEAST(1.0, GREATEST(0.0, v_a)))
    );

    IF v_distance_meters > v_radius_meters THEN
        RAISE EXCEPTION 'You are outside the workplace attendance radius'
            USING ERRCODE = '22023';
    END IF;

    UPDATE public.attendance_records
    SET clock_out_at = pg_catalog.clock_timestamp(),
        clock_out_latitude = p_latitude,
        clock_out_longitude = p_longitude,
        clock_out_distance_meters = v_distance_meters
    WHERE id = v_attendance_id;

    RETURN v_attendance_id;
END;
$$;

CREATE TRIGGER workplaces_set_updated_at
    BEFORE UPDATE ON public.workplaces
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER employees_set_updated_at
    BEFORE UPDATE ON public.employees
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER attendance_records_set_updated_at
    BEFORE UPDATE ON public.attendance_records
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.workplaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_records ENABLE ROW LEVEL SECURITY;

CREATE POLICY workplaces_select
    ON public.workplaces FOR SELECT TO authenticated
    USING (
        manager_user_id = (SELECT auth.uid())
        OR public.is_workplace_employee(id)
    );
CREATE POLICY workplaces_insert
    ON public.workplaces FOR INSERT TO authenticated
    WITH CHECK (manager_user_id = (SELECT auth.uid()));
CREATE POLICY workplaces_update
    ON public.workplaces FOR UPDATE TO authenticated
    USING (manager_user_id = (SELECT auth.uid()))
    WITH CHECK (manager_user_id = (SELECT auth.uid()));

CREATE POLICY employees_select
    ON public.employees FOR SELECT TO authenticated
    USING (
        public.is_workplace_manager(workplace_id)
        OR auth_user_id = (SELECT auth.uid())
    );
CREATE POLICY employees_insert
    ON public.employees FOR INSERT TO authenticated
    WITH CHECK (public.is_workplace_manager(workplace_id));
CREATE POLICY employees_update
    ON public.employees FOR UPDATE TO authenticated
    USING (public.is_workplace_manager(workplace_id))
    WITH CHECK (public.is_workplace_manager(workplace_id));

CREATE POLICY attendance_select
    ON public.attendance_records FOR SELECT TO authenticated
    USING (
        public.is_workplace_manager(workplace_id)
        OR public.is_attendance_owner(employee_id)
    );

REVOKE ALL ON TABLE public.workplaces, public.employees, public.attendance_records
    FROM anon, authenticated;
GRANT SELECT ON TABLE public.workplaces, public.employees TO authenticated;
GRANT INSERT (manager_user_id, name, address, time_zone, latitude, longitude,
    attendance_radius_meters) ON public.workplaces TO authenticated;
GRANT UPDATE (name, address, time_zone, latitude, longitude,
    attendance_radius_meters) ON public.workplaces TO authenticated;
GRANT INSERT (workplace_id, employee_number, first_name, last_name, email,
    phone, employment_status) ON public.employees TO authenticated;
GRANT UPDATE (employee_number, first_name, last_name, email, phone,
    employment_status) ON public.employees TO authenticated;
GRANT SELECT ON TABLE public.attendance_records TO authenticated;

REVOKE ALL ON FUNCTION public.is_workplace_manager(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_workplace_employee(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_attendance_owner(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.link_employee_account() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.clock_in(NUMERIC, NUMERIC) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.clock_out(NUMERIC, NUMERIC) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.is_workplace_manager(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_workplace_employee(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_attendance_owner(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.link_employee_account() TO authenticated;
GRANT EXECUTE ON FUNCTION public.clock_in(NUMERIC, NUMERIC) TO authenticated;
GRANT EXECUTE ON FUNCTION public.clock_out(NUMERIC, NUMERIC) TO authenticated;

COMMIT;
