const multer = require('multer');
const { MAX_FILE_BYTES } = require('../utils/fileCheck');

// Photos taken at the bike handover: up to 3 of the bike and one of the odometer.
// Kept in memory; the service checks their real type and only then stores them.
const uploadHandoverPhotos = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: MAX_FILE_BYTES,
        files: 4,
        fields: 20
    }
}).fields([
    { name: 'bike', maxCount: 3 },
    { name: 'odometer', maxCount: 1 }
]);

module.exports = uploadHandoverPhotos;
