const { pool } = require('../db');
const AppError = require('../errors/AppError');
const riderPackRepository = require('../repositories/riderPackRepository');
const prepaidLockRepository = require('../repositories/prepaidLockRepository');
const pricingRepository = require('../repositories/pricingRepository');
const { addDays, cycleOn, packUsage, lockReason } = require('../utils/prepaidCycle');
const { todayInIst } = require('./billingService');

// Prepaid riders pay for a weekly pack each 7-day cycle (counted from their rent start date) and
// can add KM top-ups during a cycle. Their KM comes out of the packs instead of being charged.

const BLOCKED_MESSAGES = {
    NoWeeklyPack: 'Buy a weekly pack to unlock your bike',
    KmUsedUp: 'Your pack KM is used up. Buy a top-up to keep riding'
};

function toPack(row) {
    return {
        kind: row.kind,
        name: row.name,
        kmIncluded: row.km_included,
        price: row.price,
        startsOn: row.starts_on,
        endsOn: row.ends_on
    };
}

// Where the rider stands today. prepaid is false for a rider not on prepaid or without a bike yet.
async function findPackState(client, { riderId, today }) {
    const rider = await riderPackRepository.findRider(client, { riderId });

    if (!rider?.rent_start_date || rider.plan_type !== 'Prepaid') {
        return { rider, prepaid: false };
    }

    const cycle = cycleOn(rider.rent_start_date, today);
    const nextCycle = { startsOn: addDays(cycle.endsOn, 1), endsOn: addDays(cycle.endsOn, 7) };
    const packs = await riderPackRepository.findPacksInRange(client, {
        riderId,
        fromDate: cycle.startsOn,
        toDate: nextCycle.endsOn
    });

    const weeklyPack = packs.find(pack => pack.kind === 'Weekly' && pack.starts_on === cycle.startsOn) ?? null;
    const nextWeeklyPack = packs.find(pack => pack.kind === 'Weekly' && pack.starts_on === nextCycle.startsOn) ?? null;
    const topUps = packs.filter(pack => pack.kind === 'TopUp' && pack.starts_on <= cycle.endsOn);

    const dailyKm = await riderPackRepository.findValidatedKm(client, { riderId, fromDate: cycle.startsOn, toDate: today });
    const usage = packUsage({
        packs: [weeklyPack, ...topUps].filter(Boolean).map(pack => ({
            kind: pack.kind,
            kmIncluded: pack.km_included,
            startsOn: pack.starts_on,
            endsOn: pack.ends_on
        })),
        dailyKm,
        today
    });

    return {
        rider,
        prepaid: true,
        cycle,
        nextCycle,
        weeklyPack,
        nextWeeklyPack,
        topUps,
        usage,
        lockReason: lockReason({ hasWeeklyPack: Boolean(weeklyPack), kmRemaining: usage.kmRemaining })
    };
}

// Why the rider cannot buy this kind of pack now, or null. A weekly pack is for this cycle or, once
// that is paid, the next one. A top-up adds KM to this cycle's weekly pack.
function whyCannotBuy(state, kind) {
    if (kind === 'Weekly') {
        return state.weeklyPack && state.nextWeeklyPack ? 'Your next week is already paid' : null;
    }

    return state.weeklyPack ? null : 'Buy a weekly pack first';
}

// The rider app's pack screen.
async function getRiderPack(riderId) {
    const state = await findPackState(pool, { riderId, today: todayInIst() });

    if (!state.prepaid) {
        throw new AppError('You are on the postpaid plan', 409, 'NOT_PREPAID');
    }

    const [lock, packs] = await Promise.all([
        prepaidLockRepository.findOpen(pool, { riderId }),
        pricingRepository.findPrepaidPacks(pool)
    ]);

    return {
        cycle: state.cycle,
        weeklyPack: state.weeklyPack && toPack(state.weeklyPack),
        topUps: state.topUps.map(toPack),
        km: state.usage,
        nextCycle: { ...state.nextCycle, weeklyPack: state.nextWeeklyPack && toPack(state.nextWeeklyPack) },
        bikeLocked: lock?.status === 'Locked',
        blockedReason: state.lockReason && BLOCKED_MESSAGES[state.lockReason],
        packsOnSale: packs
            .filter(pack => pack.is_active && !whyCannotBuy(state, pack.kind))
            .map(pack => ({
                packId: pack.pack_id,
                kind: pack.kind,
                name: pack.name,
                price: pack.price,
                kmIncluded: pack.km_included,
                validityDays: pack.validity_days
            }))
    };
}

// Runs inside the payment's transaction once a pack order is paid. A weekly pack covers the first
// cycle from today's that has none, so even a late payment buys a whole cycle. A top-up starts today
// and never runs past this cycle. Price is what the rider paid; KM is the pack's.
async function addPaidPack(client, { order, today = todayInIst() }) {
    const pack = await pricingRepository.findPrepaidPackById(client, { packId: order.prepaid_pack_id });
    const rider = await riderPackRepository.findRider(client, { riderId: order.rider_id });
    const cycle = cycleOn(rider.rent_start_date, today);
    let startsOn;
    let endsOn;

    if (pack.kind === 'Weekly') {
        const taken = new Set(await riderPackRepository.findWeeklyStarts(client, {
            riderId: order.rider_id,
            fromDate: cycle.startsOn
        }));

        startsOn = cycle.startsOn;

        while (taken.has(startsOn)) {
            startsOn = addDays(startsOn, 7);
        }

        endsOn = addDays(startsOn, 6);
    } else {
        const lastDay = addDays(today, pack.validity_days - 1);
        startsOn = today;
        endsOn = lastDay < cycle.endsOn ? lastDay : cycle.endsOn;
    }

    await riderPackRepository.insertPack(client, {
        riderId: order.rider_id,
        packId: pack.pack_id,
        kind: pack.kind,
        name: pack.name,
        kmIncluded: pack.km_included,
        price: order.amount,
        startsOn,
        endsOn,
        paymentId: order.payment_id
    });
}

module.exports = { findPackState, whyCannotBuy, getRiderPack, addPaidPack };
