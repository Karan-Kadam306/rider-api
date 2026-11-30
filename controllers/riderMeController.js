const riderMeService = require('../services/riderMeService');
const prepaidPackService = require('../services/prepaidPackService');
const riderPaymentService = require('../services/riderPaymentService');

// GET /api/rider-app/me/summary — this week's deductions and earnings, and the last payout.
async function getSummary(req, res, next) {
    try {
        return res.status(200).json(await riderMeService.getSummary(req.rider));
    } catch (error) {
        return next(error);
    }
}

// GET /api/rider-app/me/km?weeks=8 — KM per week, newest first.
async function getWeeklyKm(req, res, next) {
    try {
        return res.status(200).json(await riderMeService.getWeeklyKm(req.rider, req.query.weeks));
    } catch (error) {
        return next(error);
    }
}

// GET /api/rider-app/me/profile — personal details, bike, hub, plan, deposit and masked documents.
async function getProfile(req, res, next) {
    try {
        return res.status(200).json({ profile: await riderMeService.getProfile(req.rider) });
    } catch (error) {
        return next(error);
    }
}

// GET /api/rider-app/me/pack — a prepaid rider's cycle, packs, KM left, lock state and packs to buy.
async function getPack(req, res, next) {
    try {
        return res.status(200).json(await prepaidPackService.getRiderPack(riderMeService.activeRiderId(req.rider)));
    } catch (error) {
        return next(error);
    }
}

// POST /api/rider-app/me/pack/orders
// Header: Idempotency-Key. Body: { packId }. The amount is the pack's price, set by the server.
async function createPackOrder(req, res, next) {
    try {
        const order = await riderPaymentService.createPackOrder({
            riderId: riderMeService.activeRiderId(req.rider),
            packId: req.body?.packId,
            idempotencyKey: req.get('Idempotency-Key')
        });

        return res.status(201).json({ order });
    } catch (error) {
        return next(error);
    }
}

module.exports = { getSummary, getWeeklyKm, getProfile, getPack, createPackOrder };
