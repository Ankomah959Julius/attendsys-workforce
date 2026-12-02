# Database

The initial PostgreSQL schema is in `migrations/001_initial_schema.sql`. It supports the first-version workflow:

1. A manager creates a workplace and saves its name, timezone, and GPS coordinates.
2. The manager adds employees to that workplace.
3. Employees clock in and out; each attendance record belongs to an employee and workplace.
4. The manager dashboard can query records by workplace and clock-in time.

The workplace pin stores latitude and longitude to six decimal places. The allowed attendance radius defaults to 50 meters. The API must calculate the distance from the employee's GPS coordinates to the workplace pin and reject a clock-in or clock-out outside that radius. Store the calculated distance with each punch; do not trust a distance supplied by the client. The database validates coordinate ranges, but does not calculate the geofence distance.

Attendance records store the employee's GPS coordinates for both punches. The API should request location permission and send coordinates for each clock action. Timestamps use `TIMESTAMPTZ`; write UTC instants and use the workplace timezone when displaying them.

To apply the initial migration to an existing PostgreSQL database:

```powershell
psql $env:DATABASE_URL -v ON_ERROR_STOP=1 -f apps/api/db/migrations/001_initial_schema.sql
```

This migration is intended to run once on a new database. The API does not yet include a database connection or migration runner.
