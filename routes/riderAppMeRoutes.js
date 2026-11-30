const express = require('express');
const router = express.Router();

const controller = require('../controllers/riderMeController');

// Mounted at /api/rider-app behind requireRider: the signed-in rider's own home and profile screens.
router.get('/me/summary', controller.getSummary);
router.get('/me/km', controller.getWeeklyKm);
router.get('/me/profile', controller.getProfile);
// Prepaid riders: their packs, and buying the next one (paid like any order under /payments/orders).
router.get('/me/pack', controller.getPack);
router.post('/me/pack/orders', controller.createPackOrder);

module.exports = router;
