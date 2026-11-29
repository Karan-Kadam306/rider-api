const express = require('express');
const router = express.Router();

const controller = require('../controllers/riderMeController');

// Mounted at /api/rider-app behind requireRider: the signed-in rider's own home and profile screens.
router.get('/me/summary', controller.getSummary);
router.get('/me/km', controller.getWeeklyKm);
router.get('/me/profile', controller.getProfile);

module.exports = router;
