const h = require('../helpers');
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { JPEG, bikePendingApplication } = require('../onboardingFlow');
const billingService = require('../../services/billingService');
const { syncAll } = require('../../services/prepaidLockService');

before(async () => {
    process.env.PAYMENT_WEBHOOK_SECRET = 'test-secret';
    process.env.ENABLE_MOCK_PAY = 'true';
    await h.startServer();
});
after(h.stopServer);

let weeklyPackId;
let topUpPackId;

beforeEach(async () => {
    delete process.env.MOCK_IOT_FAIL;
    await h.resetDb();
    await h.pool.query(`INSERT INTO deposit_amounts (amount, effective_from) VALUES (2000, '2000-01-01')`);
    const { rows } = await h.pool.query(
        `INSERT INTO prepaid_packs (kind, name, price, km_included, validity_days)
         VALUES ('Weekly', '400 KM Week', 1000, 400, 7), ('TopUp', '100 KM Top-up', 300, 100, 3)
         RETURNING pack_id::int AS pack_id`
    );
    [weeklyPackId, topUpPackId] = rows.map(row => row.pack_id);
});

let keyCounter = 0;

// A prepaid rider who has collected their bike today. Returns their rider app token, ID and bike.
async function ridingPrepaidRider() {
    const { token, applicationId, riderId } = await bikePendingApplication(undefined, { packId: weeklyPackId });
    const bikeId = await h.createBike(`VIN-PREPAID-${++keyCounter}`);
    const form = new FormData();

    for (const [name, value] of Object.entries({ bikeId, odometerKm: 10, batteryPercent: 90, chargerGiven: true, helmetGiven: true })) {
        form.append(name, String(value));
    }

    form.append('bike', new Blob([JPEG]), 'bike.jpg');
    form.append('odometer', new Blob([JPEG]), 'odometer.jpg');

    const res = await h.api('POST', `/api/onboarding/applications/${applicationId}/handover`, form);
    assert.equal(res.status, 200, JSON.stringify(res.body));

    return { token, riderId, bikeId };
}

function getPack(token) {
    return h.riderApi('GET', '/api/rider-app/me/pack', undefined, token);
}

function orderPack(token, packId, key = `pack-key-${++keyCounter}`) {
    return h.riderApi('POST', '/api/rider-app/me/pack/orders', { packId }, token, { 'Idempotency-Key': key });
}

// Buys a pack in the app and pays it through the mock gateway's signed webhook.
async function buyPack(token, packId) {
    const { status, body } = await orderPack(token, packId);
    assert.equal(status, 201, JSON.stringify(body));

    const paid = await h.riderApi('POST', `/api/rider-app/payments/orders/${body.order.orderId}/mock-capture`, undefined, token);
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
}

// Moves the rider's start and packs back by days, as if that much time had passed.
async function travelBack(riderId, days) {
    await h.pool.query(`UPDATE riders SET rent_start_date = rent_start_date - $2::int WHERE rider_id = $1`, [riderId, days]);
    await h.pool.query(`UPDATE rider_plans SET starts_on = starts_on - $2::int WHERE rider_id = $1`, [riderId, days]);
    await h.pool.query(
        `UPDATE rider_prepaid_packs SET starts_on = starts_on - $2::int, ends_on = ends_on - $2::int WHERE rider_id = $1`,
        [riderId, days]
    );
}

async function openLock(riderId) {
    const { rows } = await h.pool.query(
        `SELECT reason, status FROM prepaid_bike_locks WHERE rider_id = $1 AND released_at IS NULL`,
        [riderId]
    );

    return rows[0] ?? null;
}

describe('Prepaid handover', () => {
    it('starts the first cycle today with the pack paid during onboarding', async () => {
        const { token, riderId } = await ridingPrepaidRider();
        const today = h.todayInIst();

        const { rows: plans } = await h.pool.query(`SELECT plan_type FROM rider_plans WHERE rider_id = $1`, [riderId]);
        const res = await getPack(token);

        assert.deepEqual(plans, [{ plan_type: 'Prepaid' }]);
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.deepEqual(res.body.cycle, { startsOn: today, endsOn: h.addDays(today, 6) });
        assert.deepEqual(res.body.weeklyPack, {
            kind: 'Weekly', name: '400 KM Week', kmIncluded: 400, price: 1000, startsOn: today, endsOn: h.addDays(today, 6)
        });
        assert.deepEqual(res.body.km, { kmIncluded: 400, kmUsed: 0, kmRemaining: 400, kmOver: 0 });
        assert.equal(res.body.nextCycle.weeklyPack, null);
        assert.equal(res.body.bikeLocked, false);
        assert.equal(res.body.blockedReason, null);
        assert.deepEqual(res.body.packsOnSale.map(pack => pack.kind).sort(), ['TopUp', 'Weekly']);
    });

    it('is refused to postpaid riders', async () => {
        const { token } = await bikePendingApplication();
        await h.pool.query(`UPDATE rider_applications SET status = 'Completed'`);

        const pack = await getPack(token);
        const order = await orderPack(token, weeklyPackId);

        assert.equal(pack.status, 409);
        assert.equal(pack.body.code, 'NOT_PREPAID');
        assert.equal(order.status, 409);
    });
});

describe('Billing by plan', () => {
    it('charges rent and energy only on postpaid days', async () => {
        const weekStart = h.addDays(h.currentWeekStart(), -7);
        const bikeId = await h.createBike('VIN-SWITCH-1');
        await h.createRider('R-SWITCH');
        await h.createAssignment(bikeId, 'R-SWITCH', `${h.addDays(weekStart, -10)}T09:00:00+05:30`);
        await h.pool.query(
            `INSERT INTO rider_plans (rider_id, plan_type, starts_on, ends_on)
             VALUES ('R-SWITCH', 'Postpaid', '2000-01-01', $1), ('R-SWITCH', 'Prepaid', $2, NULL)`,
            [h.addDays(weekStart, 2), h.addDays(weekStart, 3)]
        );
        await h.createKmRecord({ vin: 'VIN-SWITCH-1', bikeId, riderId: 'R-SWITCH', usageDate: h.addDays(weekStart, 1), dailyKm: 40, status: 'Validated' });
        await h.createKmRecord({ vin: 'VIN-SWITCH-1', bikeId, riderId: 'R-SWITCH', usageDate: h.addDays(weekStart, 4), dailyKm: 60, status: 'Validated' });

        const bill = await billingService.getRiderBill({ riderId: 'R-SWITCH', weekStart });

        assert.equal(bill.rental.rentalDays, 3);
        assert.equal(bill.rental.totalRental, 177);
        assert.equal(bill.energy.totalEnergyCharge, 60);
        assert.equal(bill.energy.details.find(record => record.dailyKm === 60).reason, 'Prepaid plan: KM comes out of the pack');
    });

    it('pays a prepaid rider their earnings with nothing deducted for rent or energy', async () => {
        const { token, riderId } = await ridingPrepaidRider();

        const summary = await h.riderApi('GET', '/api/rider-app/me/summary', undefined, token);
        const profile = await h.api('GET', `/api/riders/${riderId}/profile`);

        assert.equal(summary.body.thisWeek.rental.amount, 0);
        assert.equal(summary.body.thisWeek.energy.amount, 0);
        assert.equal(profile.body.currentWeekBill.totalAmount, 0);
    });
});

describe('Buying packs in the app', () => {
    it('pays for the next cycle in advance, once', async () => {
        const { token } = await ridingPrepaidRider();
        const today = h.todayInIst();

        await buyPack(token, weeklyPackId);
        const res = await getPack(token);
        const again = await orderPack(token, weeklyPackId);

        assert.deepEqual(
            [res.body.nextCycle.weeklyPack.startsOn, res.body.nextCycle.weeklyPack.endsOn],
            [h.addDays(today, 7), h.addDays(today, 13)]
        );
        assert.deepEqual(res.body.packsOnSale.map(pack => pack.kind), ['TopUp']);
        assert.equal(again.status, 409);
        assert.match(again.body.error, /next week is already paid/);
    });

    it('returns the same order for a repeated key or tap, and replaces it for another pack', async () => {
        const { token } = await ridingPrepaidRider();

        const first = await orderPack(token, weeklyPackId, 'same-key-1234');
        const repeat = await orderPack(token, weeklyPackId, 'same-key-1234');
        const secondTap = await orderPack(token, weeklyPackId);
        const otherPack = await orderPack(token, topUpPackId);
        const reusedKey = await orderPack(token, topUpPackId, 'same-key-1234');
        const { rows } = await h.pool.query(`SELECT status FROM rider_payments WHERE application_id IS NULL ORDER BY payment_id`);

        assert.equal(first.status, 201);
        assert.equal(first.body.order.amount, 1000);
        assert.equal(repeat.body.order.orderId, first.body.order.orderId);
        assert.equal(secondTap.body.order.orderId, first.body.order.orderId);
        assert.equal(otherPack.body.order.amount, 300);
        assert.equal(reusedKey.status, 409);
        assert.deepEqual(rows.map(row => row.status), ['Expired', 'Created']);
    });

    it('adds a top-up from today that never runs past the cycle', async () => {
        const { token, riderId } = await ridingPrepaidRider();
        await travelBack(riderId, 5);
        const today = h.todayInIst();

        await buyPack(token, topUpPackId);
        const res = await getPack(token);

        assert.deepEqual(res.body.topUps.map(pack => [pack.startsOn, pack.endsOn]), [[today, h.addDays(today, 1)]]);
        assert.equal(res.body.km.kmIncluded, 500);
        assert.equal(res.body.km.kmRemaining, 500);
    });

    it('needs a weekly pack before a top-up, and refuses packs taken off sale', async () => {
        const { token, riderId } = await ridingPrepaidRider();
        await travelBack(riderId, 7);
        await h.pool.query(`UPDATE prepaid_packs SET is_active = false WHERE kind = 'Weekly'`);

        const topUp = await orderPack(token, topUpPackId);
        const offSale = await orderPack(token, weeklyPackId);

        assert.equal(topUp.status, 409);
        assert.match(topUp.body.error, /Buy a weekly pack first/);
        assert.equal(offSale.status, 404);
    });
});

describe('Locking prepaid bikes', () => {
    it('locks the bike when the cycle has no weekly pack, and unlocks it once paid', async () => {
        const { token, riderId } = await ridingPrepaidRider();
        await travelBack(riderId, 7);

        const sync = await syncAll();
        const locked = await getPack(token);

        assert.deepEqual(sync.locked, [riderId]);
        assert.deepEqual(await openLock(riderId), { reason: 'NoWeeklyPack', status: 'Locked' });
        assert.equal(locked.body.bikeLocked, true);
        assert.equal(locked.body.blockedReason, 'Buy a weekly pack to unlock your bike');

        await buyPack(token, weeklyPackId);
        const unlocked = await getPack(token);

        assert.equal(await openLock(riderId), null);
        assert.equal(unlocked.body.bikeLocked, false);
        assert.equal(unlocked.body.weeklyPack.startsOn, h.todayInIst());
    });

    it('locks the bike once the pack KM is used up, and a top-up unlocks it', async () => {
        const { token, riderId, bikeId } = await ridingPrepaidRider();
        await h.createKmRecord({ vin: 'VIN-KM', bikeId, riderId, usageDate: h.todayInIst(), dailyKm: 420, status: 'Validated' });

        await syncAll();
        const locked = await getPack(token);

        assert.deepEqual(await openLock(riderId), { reason: 'KmUsedUp', status: 'Locked' });
        assert.deepEqual(locked.body.km, { kmIncluded: 400, kmUsed: 420, kmRemaining: 0, kmOver: 20 });

        await buyPack(token, topUpPackId);

        // The 20 KM ridden over the pack today come out of today's top-up.
        assert.equal(await openLock(riderId), null);
        assert.deepEqual((await getPack(token)).body.km, { kmIncluded: 500, kmUsed: 420, kmRemaining: 80, kmOver: 0 });
    });

    it('retries a lock the IoT service failed, and leaves riders with KM alone', async () => {
        const { riderId } = await ridingPrepaidRider();
        const other = await ridingPrepaidRider();
        await travelBack(riderId, 7);

        process.env.MOCK_IOT_FAIL = 'true';
        const failed = await syncAll();
        delete process.env.MOCK_IOT_FAIL;
        const retried = await syncAll();

        assert.deepEqual(failed.failed, [riderId]);
        assert.deepEqual(retried.locked, [riderId]);
        assert.equal(await openLock(other.riderId), null);
    });

    it('keeps the bike locked while an escalation or the pack still holds it', async () => {
        const { riderId, bikeId } = await ridingPrepaidRider();
        await travelBack(riderId, 7);
        await syncAll();

        const raised = await h.api('POST', `/api/riders/${riderId}/escalations`, { reasons: ['SOP Violation'], amount: 500 });
        const waived = await h.api('POST', `/api/escalations/${raised.body.escalation.escalationId}/waive`, { reason: 'First offence' });
        const unlockEvent = waived.body.escalation.events.find(event => event.eventType === 'BikeUnlocked');

        assert.equal(waived.body.escalation.lockStatus, 'Unlocked');
        assert.equal(unlockEvent.detail.stillLockedBy, 'Prepaid pack');
        assert.deepEqual(await openLock(riderId), { reason: 'NoWeeklyPack', status: 'Locked' });

        const returned = await h.api('POST', `/api/bikes/${bikeId}/return`);

        assert.equal(returned.status, 200);
        assert.equal(await openLock(riderId), null);
    });
});
