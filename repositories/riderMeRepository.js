// Read-only queries behind the rider app's home and profile screens. Every query takes the signed-in
// rider's ID; nothing here is looked up from the URL.

// Validated KM per Monday-to-Sunday week, newest first, with 0 for weeks without any.
async function findWeeklyKm(client, { riderId, lastWeekStart, weeks }) {
    const result = await client.query(
        `SELECT TO_CHAR(w.week_start, 'YYYY-MM-DD') AS week_start,
                COALESCE(SUM(k.daily_km), 0)::float8 AS total_km,
                COUNT(k.km_record_id)::int AS days_ridden
         FROM generate_series($2::date - ($3::int - 1) * 7, $2::date, INTERVAL '7 days') AS w(week_start)
         LEFT JOIN daily_km_records k
            ON k.rider_id = $1
           AND k.status = 'Validated'
           AND k.usage_date >= w.week_start::date
           AND k.usage_date < w.week_start::date + 7
         GROUP BY w.week_start
         ORDER BY w.week_start DESC`,
        [riderId, lastWeekStart, weeks]
    );

    return result.rows;
}

// The rider with their hub, joining dates, current bike and current plan.
async function findProfile(client, { riderId }) {
    const result = await client.query(
        `SELECT r.rider_id,
                r.name,
                r.phone,
                r.status,
                TO_CHAR(r.rent_start_date, 'YYYY-MM-DD') AS rent_start_date,
                h.name AS hub_name,
                h.address AS hub_address,
                h.city AS hub_city,
                h.contact_phone AS hub_contact_phone,
                b.registration_number,
                b.chassis_number,
                ba.assigned_at,
                plan.plan_type,
                TO_CHAR(plan.starts_on, 'YYYY-MM-DD') AS plan_starts_on
         FROM riders r
         JOIN hubs h ON h.hub_id = r.hub_id
         LEFT JOIN bike_assignments ba ON ba.rider_id = r.rider_id AND ba.returned_at IS NULL
         LEFT JOIN bikes b ON b.bike_id = ba.bike_id
         LEFT JOIN rider_plans plan ON plan.rider_id = r.rider_id AND plan.ends_on IS NULL
         WHERE r.rider_id = $1`,
        [riderId]
    );

    return result.rows[0] ?? null;
}

module.exports = { findWeeklyKm, findProfile };
