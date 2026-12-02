BEGIN;

CREATE FUNCTION set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

CREATE TABLE workplaces (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    address TEXT,
    time_zone TEXT NOT NULL DEFAULT 'UTC',
    latitude NUMERIC(9, 6) NOT NULL,
    longitude NUMERIC(9, 6) NOT NULL,
    attendance_radius_meters INTEGER NOT NULL DEFAULT 50,
    manager_user_id UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT workplaces_name_not_blank CHECK (length(trim(name)) > 0),
    CONSTRAINT workplaces_latitude_valid CHECK (latitude BETWEEN -90 AND 90),
    CONSTRAINT workplaces_longitude_valid CHECK (longitude BETWEEN -180 AND 180),
    CONSTRAINT workplaces_radius_positive CHECK (attendance_radius_meters > 0)
);

CREATE TABLE employees (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workplace_id UUID NOT NULL REFERENCES workplaces(id),
    employee_number TEXT NOT NULL,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    hire_date DATE NOT NULL,
    employment_status TEXT NOT NULL DEFAULT 'active',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT employees_number_not_blank CHECK (length(trim(employee_number)) > 0),
    CONSTRAINT employees_first_name_not_blank CHECK (length(trim(first_name)) > 0),
    CONSTRAINT employees_last_name_not_blank CHECK (length(trim(last_name)) > 0),
    CONSTRAINT employees_status_valid
        CHECK (employment_status IN ('active', 'on_leave', 'terminated')),
    CONSTRAINT employees_workplace_number_unique UNIQUE (workplace_id, employee_number),
    CONSTRAINT employees_workplace_email_unique UNIQUE (workplace_id, email),
    CONSTRAINT employees_id_workplace_unique UNIQUE (id, workplace_id)
);

CREATE TABLE user_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID UNIQUE REFERENCES employees(id) ON DELETE SET NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'employee',
    is_active BOOLEAN NOT NULL DEFAULT true,
    last_login_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT user_accounts_email_not_blank CHECK (length(trim(email)) > 0),
    CONSTRAINT user_accounts_role_valid
        CHECK (role IN ('manager', 'employee'))
);

ALTER TABLE workplaces
    ADD CONSTRAINT workplaces_manager_user_id_fkey
    FOREIGN KEY (manager_user_id) REFERENCES user_accounts(id);

CREATE TABLE attendance_records (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id UUID NOT NULL,
    workplace_id UUID NOT NULL,
    clock_in_at TIMESTAMPTZ NOT NULL,
    clock_in_latitude NUMERIC(9, 6) NOT NULL,
    clock_in_longitude NUMERIC(9, 6) NOT NULL,
    clock_in_distance_meters NUMERIC(7, 2) NOT NULL,
    check_in_method TEXT NOT NULL DEFAULT 'web',
    clock_out_at TIMESTAMPTZ,
    clock_out_latitude NUMERIC(9, 6),
    clock_out_longitude NUMERIC(9, 6),
    clock_out_distance_meters NUMERIC(7, 2),
    check_out_method TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT attendance_employee_workplace_fkey
        FOREIGN KEY (employee_id, workplace_id)
        REFERENCES employees(id, workplace_id),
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
                AND clock_out_distance_meters IS NULL
                AND check_out_method IS NULL)
            OR (clock_out_at IS NOT NULL
                AND clock_out_latitude IS NOT NULL
                AND clock_out_longitude IS NOT NULL
                AND clock_out_distance_meters IS NOT NULL
                AND clock_out_latitude BETWEEN -90 AND 90
                AND clock_out_longitude BETWEEN -180 AND 180
                AND clock_out_distance_meters >= 0
                AND check_out_method IS NOT NULL
                AND check_out_method IN ('web', 'mobile', 'kiosk', 'manual'))
        ),
    CONSTRAINT attendance_check_in_method_valid
        CHECK (check_in_method IN ('web', 'mobile', 'kiosk', 'manual'))
);

CREATE TRIGGER workplaces_set_updated_at
    BEFORE UPDATE ON workplaces
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER employees_set_updated_at
    BEFORE UPDATE ON employees
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER user_accounts_set_updated_at
    BEFORE UPDATE ON user_accounts
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER attendance_records_set_updated_at
    BEFORE UPDATE ON attendance_records
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX employees_workplace_id_idx ON employees(workplace_id);
CREATE INDEX attendance_workplace_clock_in_idx
    ON attendance_records(workplace_id, clock_in_at DESC);
CREATE INDEX attendance_employee_clock_in_idx
    ON attendance_records(employee_id, clock_in_at DESC);
CREATE UNIQUE INDEX attendance_one_open_session_per_employee_idx
    ON attendance_records(employee_id)
    WHERE clock_out_at IS NULL;

COMMIT;
