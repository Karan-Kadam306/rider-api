const h = require('../helpers');
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { JPEG, AADHAAR, PAN, ACCOUNT, bikePendingApplication, getOnboarding } = require('../onboardingFlow');

before(h.startServer);
after(h.stopServer);

beforeEach(async () => {
    await h.resetDb();
    await h.pool.query(`INSERT INTO deposit_amounts (amount, effective_from) VALUES (2000, '2000-01-01')`);
});

const ME_ROUTES = ['/api/rider-app/me/summary', '/api/rider-app/me/km', '/api/rider-app/me/profile'];

function me(path, token) {
    return h.riderApi('GET', `/api/rider-app/me/${path}`, undefined, token);
}

// A rider who finished onboarding today with bike VIN-ME-<n>.
let bikeCounter = 0;

async function onboardedRider(signup) {
    const { token, applicationId, riderId } = await bikePendingApplication(signup);
    bikeCounter++;
    const bikeId = await h.createBike(`VIN-ME-${bikeCounter}`, { registrationNumber: `MH12ME${String(bikeCounter).padStart(4, '0')}` });

    const form = new FormData();
    for (const [name, value] of Object.entries({ bikeId, odometerKm: 100, batteryPercent: 90, chargerGiven: true, helmetGiven: true })) {
        form.append(name, String(value));
    }
    form.append('bike', new Blob([JPEG]), 'bike.jpg');
    form.append('odometer', new Blob([JPEG]), 'odometer.jpg');

    const res = await h.api('POST', `/api/onboarding/applications/${applicationId}/handover`, form);
    assert.equal(res.status, 200, JSON.stringify(res.body));

    return { token, riderId, bikeId };
}

describe('Before the bike is collected', () => {
    it('keeps the home screens closed and tells the rider where to collect the bike', async () => {
        const { token } = await bikePendingApplication();
        await h.pool.query(`UPDATE hubs SET address = 'Plot 7, Hinjewadi Phase 1', contact_phone = '9876500000', manager_name = 'Anil'`);

        const onboarding = await getOnboarding(token);

        assert.equal(onboarding.body.status, 'Bike Pending');
        assert.deepEqual(onboarding.body.hub, {
            name: 'Test Hub',
            address: 'Plot 7, Hinjewadi Phase 1',
            city: 'Pune',
            contactPhone: '9876500000',
            managerName: 'Anil'
        });

        for (const path of ME_ROUTES) {
            const res = await h.riderApi('GET', path, undefined, token);
            assert.equal(res.status, 409, path);
            assert.equal(res.body.code, 'NOT_ACTIVE');
        }
    });

    it('needs a signed-in rider', async () => {
        const res = await h.riderApi('GET', '/api/rider-app/me/summary');

        assert.equal(res.status, 401);
    });
});

describe('Home: this week', () => {
    it("shows this week's rental, energy and the net, matching the rider page", async () => {
        const { token, riderId, bikeId } = await onboardedRider();
        await h.createKmRecord({ vin: `VIN-ME-${bikeCounter}`, bikeId, riderId, usageDate: h.todayInIst(), dailyKm: 40, status: 'Validated' });

        const res = await me('summary', token);
        const page = await h.api('GET', `/api/riders/${riderId}/profile`);

        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.weekStart, h.currentWeekStart());
        assert.equal(res.body.weekEnd, h.addDays(h.currentWeekStart(), 6));
        assert.equal(res.body.requiresReview, false);
        assert.deepEqual(res.body.thisWeek.rental, { days: 1, amount: 59 });
        assert.deepEqual(res.body.thisWeek.energy, { km: 40, amount: 60 });
        assert.equal(res.body.thisWeek.totalDeductions, 119);
        assert.equal(res.body.thisWeek.earnings, 0);
        assert.equal(res.body.thisWeek.netPayout, page.body.currentWeekBill.netPayout);
        assert.equal(res.body.thisWeek.netPayout, -119);
        assert.equal(res.body.lastPayout, null);
    });

    it('shows the last payout', async () => {
        const { token, riderId } = await onboardedRider();
        await h.createPayoutItem(riderId, h.addDays(h.currentWeekStart(), -7), 1500);

        const res = await me('summary', token);

        assert.deepEqual(res.body.lastPayout, { weekStart: h.addDays(h.currentWeekStart(), -7), netPayout: 1500 });
    });
});

describe('KM per week', () => {
    it('lists the chosen number of weeks, newest first, with 0 for weeks without KM', async () => {
        const { token, riderId, bikeId } = await onboardedRider();
        const vin = `VIN-ME-${bikeCounter}`;
        await h.createKmRecord({ vin, bikeId, riderId, usageDate: h.todayInIst(), dailyKm: 25.5, status: 'Validated' });
        await h.createKmRecord({ vin, bikeId, riderId, usageDate: h.addDays(h.currentWeekStart(), -14), dailyKm: 30, status: 'Validated' });
        // Not validated yet, so not counted.
        await h.createKmRecord({ vin, bikeId, riderId, usageDate: h.addDays(h.currentWeekStart(), -7), dailyKm: 99, status: 'Needs Review' });

        const res = await me('km?weeks=3', token);

        assert.equal(res.status, 200);
        assert.deepEqual(res.body.weeks, [
            { weekStart: h.currentWeekStart(), totalKm: 25.5, daysRidden: 1 },
            { weekStart: h.addDays(h.currentWeekStart(), -7), totalKm: 0, daysRidden: 0 },
            { weekStart: h.addDays(h.currentWeekStart(), -14), totalKm: 30, daysRidden: 1 }
        ]);
    });

    it('shows 8 weeks by default and 1 to 12 when asked', async () => {
        const { token } = await onboardedRider();

        const byDefault = await me('km', token);
        const zero = await me('km?weeks=0', token);
        const tooMany = await me('km?weeks=13', token);
        const notANumber = await me('km?weeks=abc', token);

        assert.equal(byDefault.body.weeks.length, 8);
        assert.equal(zero.status, 400);
        assert.equal(tooMany.status, 400);
        assert.equal(notANumber.status, 400);
    });
});

describe('Profile', () => {
    it('shows the bike, hub, plan and deposit, with ID and account numbers masked', async () => {
        const { token, riderId } = await onboardedRider();

        const res = await me('profile', token);
        const { profile } = res.body;

        assert.equal(res.status, 200);
        assert.equal(profile.riderId, riderId);
        assert.equal(profile.name, 'Ravi Kumar');
        assert.equal(profile.status, 'Active');
        assert.equal(profile.rentStartDate, h.todayInIst());
        assert.equal(profile.hub.name, 'Test Hub');
        assert.equal(profile.bike.registrationNumber, `MH12ME${String(bikeCounter).padStart(4, '0')}`);
        assert.deepEqual(profile.plan, { planType: 'Postpaid', since: h.todayInIst() });
        assert.equal(profile.deposit.amount, 2000);
        assert.equal(profile.deposit.status, 'Held');
        assert.deepEqual(profile.documents.map(doc => doc.type).sort(), ['aadhaar', 'address_proof', 'dl', 'pan', 'selfie']);
        assert.equal(profile.documents.find(doc => doc.type === 'aadhaar').numberLast4, AADHAAR.slice(-4));
        assert.equal(profile.bank.accountLast4, ACCOUNT.slice(-4));

        const json = JSON.stringify(res.body);
        assert.ok(!json.includes(AADHAAR) && !json.includes(PAN) && !json.includes(ACCOUNT), 'full numbers must never be sent');
    });

    it('only ever shows the signed-in rider', async () => {
        const first = await onboardedRider();
        const second = await onboardedRider({ firstName: 'Meena', surname: 'Patil', dateOfBirth: '1996-02-10' });

        const firstProfile = await me('profile', first.token);
        const secondProfile = await me('profile', second.token);

        assert.equal(firstProfile.body.profile.riderId, first.riderId);
        assert.equal(secondProfile.body.profile.riderId, second.riderId);
        assert.equal(secondProfile.body.profile.name, 'Meena Patil');
    });

    it('opens straight away for riders added before the app', async () => {
        await h.createRider('YS-OLD-1');
        const { rows: [{ phone }] } = await h.pool.query(`SELECT phone FROM riders WHERE rider_id = 'YS-OLD-1'`);
        const { body: { devOtp } } = await h.riderApi('POST', '/api/rider-app/auth/otp/request', { phone });
        const { body: { token } } = await h.riderApi('POST', '/api/rider-app/auth/otp/verify', { phone, code: devOtp });

        const res = await me('profile', token);

        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.profile.riderId, 'YS-OLD-1');
        assert.equal(res.body.profile.bike, null);
        assert.deepEqual(res.body.profile.documents, []);
        assert.equal(res.body.profile.bank, null);
    });
});
