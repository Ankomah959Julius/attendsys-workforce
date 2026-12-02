# Supabase database

Supabase creates a PostgreSQL database when the project is created. The initial schema in `migrations/001_initial_schema.sql` adds the app's tables and access rules to that database.

## First-version flow

1. A signed-in manager creates one workplace with its GPS coordinates.
2. The manager adds employees with their names, employee numbers, and email addresses.
3. While setting up the workplace, the manager chooses the permitted attendance radius. The manager can change that radius later.
4. An employee signs up with the same email address and confirms it. The app calls `link_employee_account()` to link that Auth account to the employee record.
5. The employee calls `clock_in(latitude, longitude)` and `clock_out(latitude, longitude)`. The database calculates the distance to the workplace pin, rejects punches outside the manager-configured radius, and stores the server timestamp and calculated distance.
6. Row Level Security lets managers view their workplace's employees and attendance; employees see their own records.

The application must use Supabase Auth and call the clock functions through the signed-in Supabase client. Direct attendance table inserts and updates are not granted. GPS coordinates are still supplied by the device/browser and are not cryptographic proof of physical location.

## Apply to Supabase

Run this initial migration once in the target project's Supabase Dashboard **SQL Editor**. It creates tables in the existing Supabase PostgreSQL database; it does not create a new Supabase project or database server.

The API currently has no database connection or migration runner. Do not apply this initial migration a second time; it creates the objects without `IF NOT EXISTS`.
