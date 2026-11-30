// Which plan a rider is on from which day. A day with no plan row is billed as Postpaid.

// Starts the rider's first plan. The unique index on the current plan stops a second one.
async function startPlan(client, { riderId, planType, startsOn }) {
    await client.query(
        `INSERT INTO rider_plans (rider_id, plan_type, starts_on)
         VALUES ($1, $2, $3)`,
        [riderId, planType, startsOn]
    );
}

async function findCurrentPlan(client, { riderId }) {
    const result = await client.query(
        `SELECT plan_type, TO_CHAR(starts_on, 'YYYY-MM-DD') AS starts_on
         FROM rider_plans
         WHERE rider_id = $1
           AND ends_on IS NULL`,
        [riderId]
    );

    return result.rows[0] ?? null;
}

// Prepaid plan periods overlapping fromDate..toDate, for one rider or all. ends_on is the last
// prepaid day; null means still prepaid.
async function findPrepaidPeriods(client, { fromDate, toDate, riderId = null }) {
    const result = await client.query(
        `SELECT rider_id,
                TO_CHAR(starts_on, 'YYYY-MM-DD') AS starts_on,
                TO_CHAR(ends_on, 'YYYY-MM-DD') AS ends_on
         FROM rider_plans
         WHERE plan_type = 'Prepaid'
           AND starts_on <= $2::date
           AND (ends_on IS NULL OR ends_on >= $1::date)
           AND ($3::text IS NULL OR rider_id = $3)`,
        [fromDate, toDate, riderId]
    );

    return result.rows;
}

// True if the rider was on a prepaid plan on date. Those days have no rental or energy charge.
function isPrepaidOn(periods, riderId, date) {
    return periods.some(period =>
        period.rider_id === riderId &&
        period.starts_on <= date &&
        (period.ends_on === null || period.ends_on >= date));
}

module.exports = { startPlan, findCurrentPlan, findPrepaidPeriods, isPrepaidOn };
