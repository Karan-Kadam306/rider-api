// Bikes locked because their prepaid rider's pack ran out. A lock is open until released_at is set.

const LOCK_COLUMNS = `lock_id::int AS lock_id,
                rider_id,
                bike_id::int AS bike_id,
                reason,
                status,
                created_at`;

async function findOpen(client, { riderId }) {
    const result = await client.query(
        `SELECT ${LOCK_COLUMNS}
         FROM prepaid_bike_locks
         WHERE rider_id = $1 AND released_at IS NULL`,
        [riderId]
    );

    return result.rows[0] ?? null;
}

async function findOpenByBike(client, { bikeId }) {
    const result = await client.query(
        `SELECT ${LOCK_COLUMNS}
         FROM prepaid_bike_locks
         WHERE bike_id = $1 AND released_at IS NULL`,
        [bikeId]
    );

    return result.rows;
}

// True while a pack lock is actually holding the bike locked.
async function isBikeHeld(client, { bikeId }) {
    const result = await client.query(
        `SELECT 1 FROM prepaid_bike_locks
         WHERE bike_id = $1 AND released_at IS NULL AND status = 'Locked'
         LIMIT 1`,
        [bikeId]
    );

    return result.rowCount > 0;
}

// Returns the new lock's ID, or null if another sync opened one for this rider first.
async function insertLock(client, { riderId, bikeId, reason }) {
    const result = await client.query(
        `INSERT INTO prepaid_bike_locks (rider_id, bike_id, reason)
         VALUES ($1, $2, $3)
         ON CONFLICT (rider_id) WHERE released_at IS NULL DO NOTHING
         RETURNING lock_id::int AS lock_id`,
        [riderId, bikeId, reason]
    );

    return result.rows[0]?.lock_id ?? null;
}

async function markLocked(client, { lockId, lockRef }) {
    await client.query(
        `UPDATE prepaid_bike_locks SET status = 'Locked', lock_ref = $2 WHERE lock_id = $1`,
        [lockId, lockRef]
    );
}

async function release(client, { lockIds, reason }) {
    await client.query(
        `UPDATE prepaid_bike_locks SET released_at = now(), release_reason = $2
         WHERE lock_id = ANY($1::bigint[]) AND released_at IS NULL`,
        [lockIds, reason]
    );
}

// Riders the lock sync checks: Active prepaid riders with a bike, and anyone with an open lock.
async function findRidersToSync(client) {
    const result = await client.query(
        `SELECT r.rider_id
         FROM riders r
         JOIN rider_plans rp ON rp.rider_id = r.rider_id AND rp.ends_on IS NULL AND rp.plan_type = 'Prepaid'
         JOIN bike_assignments ba ON ba.rider_id = r.rider_id AND ba.returned_at IS NULL
         WHERE r.status = 'Active'
         UNION
         SELECT rider_id FROM prepaid_bike_locks WHERE released_at IS NULL
         ORDER BY rider_id`
    );

    return result.rows.map(row => row.rider_id);
}

module.exports = { findOpen, findOpenByBike, isBikeHeld, insertLock, markLocked, release, findRidersToSync };
