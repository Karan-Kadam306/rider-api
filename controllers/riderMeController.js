const riderMeService = require('../services/riderMeService');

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

module.exports = { getSummary, getWeeklyKm, getProfile };
