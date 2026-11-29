const express = require('express');
const controller = require('../controllers/onboardingReviewController');
const { requireRole } = require('../middleware/requireRole');
const uploadHandoverPhotos = require('../middleware/uploadHandoverPhotos');

const router = express.Router();

// Reviewing rider applications: admins, staff and onboarding users.
router.use(requireRole('admin', 'staff', 'onboarding'));

router.get('/approval-options', controller.getApprovalOptions);

router.get('/applications', controller.listApplications);
router.get('/applications/counts', controller.getTabCounts);
router.get('/applications/:applicationId', controller.getApplication);
router.get('/applications/:applicationId/files/:fileId', controller.getFile);

router.patch('/applications/:applicationId/items/:item', controller.reviewItem);
router.post('/applications/:applicationId/hold', controller.hold);
router.post('/applications/:applicationId/release', controller.release);
router.post('/applications/:applicationId/request-changes', controller.requestChanges);
router.post('/applications/:applicationId/reject', controller.reject);
router.post('/applications/:applicationId/approve', controller.approve);
// The fallback when the rider paid but the payment provider's webhook never came: admins only.
router.post('/applications/:applicationId/mark-paid', requireRole('admin'), controller.markPaid);

// The first bike, handed over at the rider's hub.
router.get('/applications/:applicationId/available-bikes', controller.listAvailableBikes);
router.post('/applications/:applicationId/handover', uploadHandoverPhotos, controller.handOverBike);
router.get('/applications/:applicationId/handover-files/:fileId', controller.getHandoverFile);

module.exports = router;
