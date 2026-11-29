// Which plan a rider is on from which day. Prepaid billing reads this; until then every rider is billed
// as Postpaid.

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

module.exports = { startPlan, findCurrentPlan };
