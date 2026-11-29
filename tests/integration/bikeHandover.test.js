const h = require('../helpers');
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { JPEG, REVIEW_ITEMS, bikePendingApplication, submittedApplication, put, signUp, completeSteps, submit } = require('../onboardingFlow');

before(h.startServer);
after(h.stopServer);

beforeEach(async () => {
    await h.resetDb();
    await h.pool.query(`INSERT INTO deposit_amounts (amount, effective_from) VALUES (2000, '2000-01-01')`);
});

const PDF = Buffer.from('%PDF-1.4 test');
const appBase = applicationId => `/api/onboarding/applications/${applicationId}`;

const CHECKLIST = { odometerKm: '1520', batteryPercent: '95', chargerGiven: 'true', helmetGiven: 'false', note: 'Small scratch on the left mirror' };

// The handover form as the admin panel sends it. files: { bike: [..], odometer: [..] }.
function handOver(applicationId, bikeId, { fields = {}, files = { bike: [JPEG], odometer: [JPEG] }, cookie } = {}) {
    const form = new FormData();

    for (const [name, value] of Object.entries({ bikeId, ...CHECKLIST, ...fields })) {
        if (value !== undefined) {
            form.append(name, String(value));
        }
    }

    for (const [name, contents] of Object.entries(files)) {
        contents.forEach((content, index) => form.append(name, new Blob([content]), `${name}-${index}.jpg`));
    }

    return h.api('POST', `${appBase(applicationId)}/handover`, form, cookie ? { Cookie: cookie } : {});
}

function storedFileCount() {
    return fs.readdirSync(h.uploadDir, { recursive: true }).filter(name => /\.\w+$/.test(name)).length;
}

describe('Handing over the first bike', () => {
    it('assigns the bike, activates the rider from today and completes onboarding', async () => {
        const { applicationId, riderId } = await bikePendingApplication();
        const bikeId = await h.createBike('VIN-HANDOVER-1', { registrationNumber: 'MH12AB1001' });
        const filesBefore = storedFileCount();

        const res = await handOver(applicationId, bikeId, { files: { bike: [JPEG, JPEG], odometer: [JPEG] } });

        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.application.status, 'Completed');
        assert.equal(res.body.application.handover.bike.registrationNumber, 'MH12AB1001');
        assert.equal(res.body.application.handover.odometerKm, 1520);
        assert.equal(res.body.application.handover.chargerGiven, true);
        assert.equal(res.body.application.handover.helmetGiven, false);
        assert.deepEqual(res.body.application.handover.files.map(file => file.kind), ['bike', 'bike', 'odometer']);
        assert.equal(res.body.application.timeline.at(-1).event, 'bike_handed_over');

        const { rows: [rider] } = await h.pool.query(
            `SELECT status, TO_CHAR(rent_start_date, 'YYYY-MM-DD') AS rent_start_date FROM riders WHERE rider_id = $1`,
            [riderId]
        );
        const { rows: [bike] } = await h.pool.query('SELECT status FROM bikes WHERE bike_id = $1', [bikeId]);
        const { rows: plans } = await h.pool.query(
            `SELECT plan_type, TO_CHAR(starts_on, 'YYYY-MM-DD') AS starts_on, ends_on FROM rider_plans WHERE rider_id = $1`,
            [riderId]
        );

        assert.deepEqual(rider, { status: 'Active', rent_start_date: h.todayInIst() });
        assert.equal(bike.status, 'Assigned');
        assert.deepEqual(plans, [{ plan_type: 'Postpaid', starts_on: h.todayInIst(), ends_on: null }]);
        assert.equal(storedFileCount(), filesBefore + 3);
    });

    it('charges rent from the handover day and lists the rider as Active', async () => {
        const { applicationId, riderId } = await bikePendingApplication();
        const bikeId = await h.createBike('VIN-HANDOVER-2');

        await handOver(applicationId, bikeId);

        const profile = await h.api('GET', `/api/riders/${riderId}/profile`);
        const active = await h.api('GET', '/api/riders?status=Active');

        assert.equal(profile.body.currentWeekBill.rental.rentalDays, 1);
        assert.equal(Number(profile.body.currentAssignment.bikeId), bikeId);
        assert.deepEqual(active.body.riders.map(rider => rider.rider_id), [riderId]);
    });

    it('keeps the rent start date when the rider later swaps bikes', async () => {
        const { applicationId, riderId } = await bikePendingApplication();
        const firstBike = await h.createBike('VIN-HANDOVER-3');
        const secondBike = await h.createBike('VIN-HANDOVER-4');
        await handOver(applicationId, firstBike);
        await h.pool.query(`UPDATE riders SET rent_start_date = CURRENT_DATE - 10 WHERE rider_id = $1`, [riderId]);

        const returned = await h.api('POST', `/api/bikes/${firstBike}/return`);
        const assigned = await h.api('POST', '/api/bike-assignments', { bikeId: secondBike, riderId, clientId: 'admin-panel' }, { 'Idempotency-Key': 'swap-key-1234' });
        const { rows: [rider] } = await h.pool.query(
            `SELECT rent_start_date = CURRENT_DATE - 10 AS unchanged FROM riders WHERE rider_id = $1`,
            [riderId]
        );

        assert.equal(returned.status, 200, JSON.stringify(returned.body));
        assert.equal(assigned.status, 201, JSON.stringify(assigned.body));
        assert.equal(rider.unchanged, true);
    });

    it('can be viewed again: the photos stream, but only for their own application', async () => {
        const first = await bikePendingApplication();
        const second = await bikePendingApplication();
        await handOver(first.applicationId, await h.createBike('VIN-HANDOVER-5'));

        const { body: { application } } = await h.api('GET', appBase(first.applicationId));
        const fileId = application.handover.files[0].fileId;

        const own = await fetch(h.url(`${appBase(first.applicationId)}/handover-files/${fileId}`), { headers: { Cookie: (await adminCookie()) } });
        const other = await h.api('GET', `${appBase(second.applicationId)}/handover-files/${fileId}`);

        assert.equal(own.status, 200);
        assert.equal(own.headers.get('content-type'), 'image/jpeg');
        assert.deepEqual(Buffer.from(await own.arrayBuffer()), JPEG);
        assert.equal(other.status, 404);
    });
});

// A fresh admin session for raw fetch calls that read a binary body.
async function adminCookie() {
    const userId = await h.createUser({ email: `viewer-${Date.now()}@test.local`, role: 'admin' });
    return h.signIn(userId);
}

describe('Refusing a handover', () => {
    it('only hands a bike to an application waiting for one', async () => {
        const { applicationId } = await submittedApplication();
        const bikeId = await h.createBike('VIN-REFUSE-1');

        const res = await handOver(applicationId, bikeId);

        assert.equal(res.status, 409);
        assert.match(res.body.error, /Pending Review application cannot be given a bike/);
    });

    it('refuses prepaid riders until prepaid billing is live, and removes the photos', async () => {
        const { rows: [{ pack_id: packId }] } = await h.pool.query(
            `INSERT INTO prepaid_packs (kind, name, price, km_included, validity_days)
             VALUES ('Weekly', '400 KM Week', 1000, 400, 7) RETURNING pack_id::int AS pack_id`
        );
        const token = await signUp();
        await completeSteps(token, { overrides: { plan: t => put(t, 'plan', { planType: 'Prepaid', packId }) } });
        const { body: { applicationNo } } = await submit(token);
        const { rows: [{ application_id: applicationId }] } = await h.pool.query(
            'SELECT application_id::int AS application_id FROM rider_applications WHERE application_no = $1',
            [applicationNo]
        );

        for (const item of REVIEW_ITEMS) {
            await h.api('PATCH', `${appBase(applicationId)}/items/${item}`, { status: 'Verified' });
        }

        await h.api('POST', `${appBase(applicationId)}/approve`, { hubId: h.getDefaultHubId() });
        await h.api('POST', `${appBase(applicationId)}/mark-paid`, { purpose: 'Deposit', reference: 'UTR-PRE-1' });
        const paid = await h.api('POST', `${appBase(applicationId)}/mark-paid`, { purpose: 'PrepaidPack', reference: 'UTR-PRE-2' });
        assert.equal(paid.body.application.status, 'Bike Pending');

        const filesBefore = storedFileCount();
        const res = await handOver(applicationId, await h.createBike('VIN-REFUSE-2'));

        assert.equal(res.status, 409);
        assert.match(res.body.error, /Prepaid riders get their bike once prepaid billing is live/);
        assert.equal(storedFileCount(), filesBefore);
    });

    it('refuses a bike from another hub or one that is not available', async () => {
        const { applicationId } = await bikePendingApplication();
        const otherHub = await h.createHub('Other Hub');
        const elsewhere = await h.createBike('VIN-REFUSE-3', { hubId: otherHub });
        const inService = await h.createBike('VIN-REFUSE-4', { status: 'Maintenance' });

        const wrongHub = await handOver(applicationId, elsewhere);
        const unavailable = await handOver(applicationId, inService);
        const missing = await handOver(applicationId, 999999);

        assert.equal(wrongHub.status, 409);
        assert.match(wrongHub.body.error, /another hub/);
        assert.equal(unavailable.status, 409);
        assert.match(unavailable.body.error, /not available/);
        assert.equal(missing.status, 404);
    });

    it('hands over only once', async () => {
        const { applicationId, riderId } = await bikePendingApplication();

        const first = await handOver(applicationId, await h.createBike('VIN-ONCE-1'));
        const again = await handOver(applicationId, await h.createBike('VIN-ONCE-2'));
        const { rows: [{ count }] } = await h.pool.query('SELECT count(*)::int AS count FROM bike_assignments WHERE rider_id = $1', [riderId]);

        assert.equal(first.status, 200);
        assert.equal(again.status, 409);
        assert.equal(count, 1);
    });

    it('gives one bike to only one of two riders handed it at the same time', async () => {
        const first = await bikePendingApplication();
        const second = await bikePendingApplication();
        const bikeId = await h.createBike('VIN-RACE-1');

        const results = await Promise.all([handOver(first.applicationId, bikeId), handOver(second.applicationId, bikeId)]);
        const { rows: [{ count }] } = await h.pool.query('SELECT count(*)::int AS count FROM bike_assignments WHERE bike_id = $1', [bikeId]);

        assert.deepEqual(results.map(res => res.status).sort(), [200, 409]);
        assert.equal(count, 1);
    });

    it('checks the checklist and the photos', async () => {
        const { applicationId } = await bikePendingApplication();
        const bikeId = await h.createBike('VIN-CHECK-1');

        const noOdometer = await handOver(applicationId, bikeId, { files: { bike: [JPEG] } });
        const noBikePhoto = await handOver(applicationId, bikeId, { files: { odometer: [JPEG] } });
        const pdf = await handOver(applicationId, bikeId, { files: { bike: [PDF], odometer: [JPEG] } });
        const tooManyPhotos = await handOver(applicationId, bikeId, { files: { bike: [JPEG, JPEG, JPEG, JPEG], odometer: [JPEG] } });
        const battery = await handOver(applicationId, bikeId, { fields: { batteryPercent: '101' } });
        const odometer = await handOver(applicationId, bikeId, { fields: { odometerKm: '-5' } });
        const charger = await handOver(applicationId, bikeId, { fields: { chargerGiven: 'yes' } });
        const longNote = await handOver(applicationId, bikeId, { fields: { note: 'x'.repeat(501) } });

        assert.equal(noOdometer.status, 400);
        assert.match(noOdometer.body.error, /odometer/);
        assert.equal(noBikePhoto.status, 400);
        assert.equal(pdf.status, 400);
        assert.match(pdf.body.error, /Only JPEG or PNG/);
        assert.equal(tooManyPhotos.status, 400);
        assert.equal(battery.status, 400);
        assert.equal(odometer.status, 400);
        assert.equal(charger.status, 400);
        assert.equal(longNote.status, 400);

        const { body: { application } } = await h.api('GET', appBase(applicationId));
        assert.equal(application.status, 'Bike Pending');
    });

    it('sends a rider still onboarding to the Bike tab instead of the Bikes page', async () => {
        const { riderId } = await bikePendingApplication();
        const bikeId = await h.createBike('VIN-BIKES-PAGE-1');

        const res = await h.api('POST', '/api/bike-assignments', { bikeId, riderId, clientId: 'admin-panel' }, { 'Idempotency-Key': 'onboarding-key-1' });

        assert.equal(res.status, 409);
        assert.match(res.body.error, /still onboarding/);
    });
});

describe('Choosing the bike', () => {
    it("lists only available bikes at the rider's hub, and searches them", async () => {
        const { applicationId } = await bikePendingApplication();
        const otherHub = await h.createHub('Far Hub');
        await h.createBike('VIN-PICK-1', { registrationNumber: 'MH12PK0001' });
        await h.createBike('VIN-PICK-2', { registrationNumber: 'MH12PK0002' });
        await h.createBike('VIN-PICK-3', { registrationNumber: 'MH12PK0003', status: 'Maintenance' });
        await h.createBike('VIN-PICK-4', { registrationNumber: 'MH12PK0004', hubId: otherHub });

        const all = await h.api('GET', `${appBase(applicationId)}/available-bikes`);
        const searched = await h.api('GET', `${appBase(applicationId)}/available-bikes?search=0002`);

        assert.equal(all.status, 200);
        assert.equal(all.body.hub.name, 'Test Hub');
        assert.deepEqual(all.body.bikes.map(bike => bike.registrationNumber), ['MH12PK0001', 'MH12PK0002']);
        assert.deepEqual(searched.body.bikes.map(bike => bike.registrationNumber), ['MH12PK0002']);
    });

    it('is only offered while the application waits for a bike', async () => {
        const { applicationId } = await submittedApplication();

        const res = await h.api('GET', `${appBase(applicationId)}/available-bikes`);

        assert.equal(res.status, 409);
    });
});

describe('Who can hand over', () => {
    it('lets onboarding users hand over, but never return or reassign bikes', async () => {
        const { applicationId } = await bikePendingApplication();
        const bikeId = await h.createBike('VIN-ROLE-1');
        const cookie = await h.signIn(await h.createUser({ email: 'exec@test.local', role: 'onboarding' }));

        const handedOver = await handOver(applicationId, bikeId, { cookie });
        const returned = await h.api('POST', `/api/bikes/${bikeId}/return`, undefined, { Cookie: cookie });
        const assigned = await h.api('POST', '/api/bike-assignments', { bikeId, riderId: 'X', clientId: 'x' }, { Cookie: cookie, 'Idempotency-Key': 'role-key-1234' });

        assert.equal(handedOver.status, 200, JSON.stringify(handedOver.body));
        assert.equal(returned.status, 403);
        assert.equal(assigned.status, 403);
    });

    it('does not let team leaders hand over', async () => {
        const { applicationId } = await bikePendingApplication();
        const cookie = await h.signIn(await h.createUser({ email: 'tl@test.local', role: 'team_leader' }));

        const res = await handOver(applicationId, await h.createBike('VIN-ROLE-2'), { cookie });

        assert.equal(res.status, 403);
    });
});
