// The weekly packs and KM top-ups prepaid riders have paid for, and the KM that uses them up.

const PACK_COLUMNS = `rider_pack_id::int AS rider_pack_id,
                pack_id::int AS pack_id,
                kind,
                name,
                km_included,
                price::float8 AS price,
                TO_CHAR(starts_on, 'YYYY-MM-DD') AS starts_on,
                TO_CHAR(ends_on, 'YYYY-MM-DD') AS ends_on,
                created_at`;

// What the pack screens and the lock sync need about a rider: their current plan and current bike.
async function findRider(client, { riderId }) {
    const result = await client.query(
        `SELECT r.rider_id,
                r.status,
                TO_CHAR(r.rent_start_date, 'YYYY-MM-DD') AS rent_start_date,
                rp.plan_type,
                ba.bike_id::int AS bike_id
         FROM riders r
         LEFT JOIN rider_plans rp ON rp.rider_id = r.rider_id AND rp.ends_on IS NULL
         LEFT JOIN bike_assignments ba ON ba.rider_id = r.rider_id AND ba.returned_at IS NULL
         WHERE r.rider_id = $1`,
        [riderId]
    );

    return result.rows[0] ?? null;
}

// Packs that cover any day from fromDate to toDate, oldest first.
async function findPacksInRange(client, { riderId, fromDate, toDate }) {
    const result = await client.query(
        `SELECT ${PACK_COLUMNS}
         FROM rider_prepaid_packs
         WHERE rider_id = $1
           AND starts_on <= $3::date
           AND ends_on >= $2::date
         ORDER BY starts_on, rider_pack_id`,
        [riderId, fromDate, toDate]
    );

    return result.rows;
}

// Start dates of the rider's weekly packs from fromDate on.
async function findWeeklyStarts(client, { riderId, fromDate }) {
    const result = await client.query(
        `SELECT TO_CHAR(starts_on, 'YYYY-MM-DD') AS starts_on
         FROM rider_prepaid_packs
         WHERE rider_id = $1 AND kind = 'Weekly' AND starts_on >= $2::date
         ORDER BY starts_on`,
        [riderId, fromDate]
    );

    return result.rows.map(row => row.starts_on);
}

async function insertPack(client, { riderId, packId, kind, name, kmIncluded, price, startsOn, endsOn, paymentId }) {
    await client.query(
        `INSERT INTO rider_prepaid_packs
            (rider_id, pack_id, kind, name, km_included, price, starts_on, ends_on, payment_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [riderId, packId, kind, name, kmIncluded, price, startsOn, endsOn, paymentId]
    );
}

// Validated KM per day for the rider, the KM their packs pay for.
async function findValidatedKm(client, { riderId, fromDate, toDate }) {
    const result = await client.query(
        `SELECT TO_CHAR(usage_date, 'YYYY-MM-DD') AS date, SUM(daily_km)::float8 AS km
         FROM daily_km_records
         WHERE rider_id = $1
           AND status = 'Validated'
           AND usage_date BETWEEN $2::date AND $3::date
         GROUP BY usage_date
         ORDER BY usage_date`,
        [riderId, fromDate, toDate]
    );

    return result.rows;
}

module.exports = { findRider, findPacksInRange, findWeeklyStarts, insertPack, findValidatedKm };
