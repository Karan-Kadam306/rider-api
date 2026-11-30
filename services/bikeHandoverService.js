const { pool, inTransaction } = require('../db');
const AppError = require('../errors/AppError');
const applicationRepository = require('../repositories/applicationRepository');
const reviewRepository = require('../repositories/applicationReviewRepository');
const riderRepository = require('../repositories/riderRepository');
const bikeAssignmentRepository = require('../repositories/bikeAssignmentRepository');
const handoverRepository = require('../repositories/bikeHandoverRepository');
const riderPlanRepository = require('../repositories/riderPlanRepository');
const riderPaymentRepository = require('../repositories/riderPaymentRepository');
const prepaidPackService = require('./prepaidPackService');
const fileStore = require('./storage');
const { checkUpload } = require('../utils/fileCheck');
const { todayInIst } = require('./billingService');

// The first bike is handed over at the rider's hub. In one transaction the bike is assigned, the
// checklist and photos are saved, the rider becomes Active with their rent starting today, and
// onboarding is Completed. A prepaid rider's first cycle starts today with the pack they paid for.

const MAX_BIKE_PHOTOS = 3;
const NOTE_MAX_LENGTH = 500;
const BIKE_PICKER_LIMIT = 20;

function parseId(value, field) {
    if (!/^[1-9]\d{0,14}$/.test(String(value))) {
        throw new AppError(`${field} must be a positive whole number`, 400);
    }

    return Number(value);
}

function parseWholeNumber(value, field, max) {
    if (!/^\d{1,7}$/.test(String(value ?? '').trim()) || Number(value) > max) {
        throw new AppError(`${field} must be a whole number from 0 to ${max}`, 400);
    }

    return Number(value);
}

// The form is multipart, so yes/no answers arrive as 'true' or 'false'.
function parseYesNo(value, field) {
    if (![true, false, 'true', 'false'].includes(value)) {
        throw new AppError(`${field} must be true or false`, 400);
    }

    return value === true || value === 'true';
}

function cleanNote(value) {
    const clean = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';

    if (clean.length > NOTE_MAX_LENGTH) {
        throw new AppError(`note must be at most ${NOTE_MAX_LENGTH} characters`, 400);
    }

    return clean || null;
}

// 1 to 3 photos of the bike and exactly one of the odometer, checked by their content.
function checkPhotos(uploads) {
    const bike = uploads?.bike ?? [];
    const odometer = uploads?.odometer ?? [];

    if (bike.length < 1 || bike.length > MAX_BIKE_PHOTOS) {
        throw new AppError(`Add 1 to ${MAX_BIKE_PHOTOS} photos of the bike`, 400);
    }

    if (odometer.length !== 1) {
        throw new AppError('Add one photo of the odometer', 400);
    }

    return [
        ...bike.map(buffer => ({ kind: 'bike', buffer })),
        ...odometer.map(buffer => ({ kind: 'odometer', buffer }))
    ].map(file => ({ ...file, ...checkUpload(file.buffer, { allowPdf: false }) }));
}

// The rider of a Bike Pending application. Read without a lock: only for showing choices.
async function findBikePendingRider(applicationId) {
    const application = await reviewRepository.findReviewInfo(pool, { applicationId });

    if (!application) {
        throw new AppError('Application not found', 404);
    }

    if (application.status !== 'Bike Pending') {
        throw new AppError(`A ${application.status} application is not waiting for a bike`, 409);
    }

    return riderRepository.findById(application.rider_id);
}

// Available bikes at the rider's hub, for the handover dialog's picker.
async function listAvailableBikes({ applicationId, search }) {
    const rider = await findBikePendingRider(parseId(applicationId, 'applicationId'));
    const term = typeof search === 'string' ? search.trim() : '';

    const bikes = await handoverRepository.findAvailableBikesInHub(pool, {
        hubId: rider.hub_id,
        search: term ? `%${term}%` : null,
        limit: BIKE_PICKER_LIMIT
    });

    return {
        hub: { hubId: rider.hub_id, name: rider.hub_name },
        bikes: bikes.map(bike => ({
            bikeId: bike.bike_id,
            registrationNumber: bike.registration_number,
            chassisNumber: bike.chassis_number
        }))
    };
}

async function handOverBike({ applicationId, bikeId, odometerKm, batteryPercent, chargerGiven, helmetGiven, note, uploads, userId }) {
    const id = parseId(applicationId, 'applicationId');
    const checklist = {
        bikeId: parseId(bikeId, 'bikeId'),
        odometerKm: parseWholeNumber(odometerKm, 'odometerKm', 1000000),
        batteryPercent: parseWholeNumber(batteryPercent, 'batteryPercent', 100),
        chargerGiven: parseYesNo(chargerGiven, 'chargerGiven'),
        helmetGiven: parseYesNo(helmetGiven, 'helmetGiven'),
        note: cleanNote(note)
    };
    const photos = checkPhotos(uploads);

    // Photos are written first so the transaction stays short; if the handover fails they are deleted.
    const stored = [];

    try {
        for (const photo of photos) {
            stored.push({ ...photo, storageKey: await fileStore.save(photo.buffer, photo.ext) });
        }

        await inTransaction(async client => {
            const application = await applicationRepository.findForUpdate(client, { applicationId: id });

            if (!application) {
                throw new AppError('Application not found', 404);
            }

            if (application.status !== 'Bike Pending') {
                throw new AppError(`A ${application.status} application cannot be given a bike`, 409);
            }

            // Bike before rider, the same order as assigning a bike from the Bikes page.
            const bike = await bikeAssignmentRepository.findBikeForUpdate(client, checklist.bikeId);

            if (!bike) {
                throw new AppError('Bike not found', 404);
            }

            if (bike.status !== 'Available') {
                throw new AppError('Bike is not available', 409);
            }

            const rider = await riderRepository.findForUpdate(client, application.rider_id);

            if (rider.status !== 'Inactive') {
                throw new AppError(`A ${rider.status} rider cannot be given their first bike`, 409);
            }

            if (bike.hub_id !== rider.hub_id) {
                throw new AppError("This bike is at another hub. Move it to the rider's hub first", 409);
            }

            if (await bikeAssignmentRepository.findActiveAssignmentByRider(client, rider.rider_id)) {
                throw new AppError('Rider already has a bike', 409);
            }

            const assignment = await bikeAssignmentRepository.createAssignment(client, bike.bike_id, rider.rider_id);
            await bikeAssignmentRepository.markBikeAssigned(client, bike.bike_id);

            const today = todayInIst();
            await riderRepository.activateRider(client, { riderId: rider.rider_id, rentStartDate: today });

            if (!await riderPlanRepository.findCurrentPlan(client, { riderId: rider.rider_id })) {
                await riderPlanRepository.startPlan(client, { riderId: rider.rider_id, planType: application.plan_type, startsOn: today });
            }

            if (application.plan_type === 'Prepaid') {
                const payments = await riderPaymentRepository.findByApplication(client, { applicationId: id });
                const packPayment = payments.find(payment => payment.purpose === 'PrepaidPack' && payment.status === 'Paid');

                await prepaidPackService.addPaidPack(client, { order: packPayment, today });
            }

            const { handover_id: handoverId } = await handoverRepository.insertHandover(client, {
                ...checklist,
                assignmentId: assignment.assignment_id,
                applicationId: id,
                userId
            });

            for (const photo of stored) {
                await handoverRepository.insertHandoverFile(client, { handoverId, ...photo });
            }

            await applicationRepository.markCompleted(client, { applicationId: id });
            await applicationRepository.insertEvent(client, {
                applicationId: id,
                eventType: 'bike_handed_over',
                fromStatus: 'Bike Pending',
                toStatus: 'Completed',
                actorType: 'user',
                actorUserId: userId,
                note: checklist.note,
                data: {
                    bikeId: bike.bike_id,
                    registrationNumber: bike.registration_number,
                    odometerKm: checklist.odometerKm,
                    batteryPercent: checklist.batteryPercent
                }
            });
        });
    } catch (error) {
        await Promise.all(stored.map(photo => fileStore.delete(photo.storageKey)));
        throw error;
    }

    return id;
}

// The handover for the review page and the rider's Onboarding tab.
async function getHandover(applicationId) {
    const row = await handoverRepository.findByApplication(pool, { applicationId });

    return row && {
        bike: { bikeId: row.bike_id, registrationNumber: row.registration_number, chassisNumber: row.chassis_number },
        odometerKm: row.odometer_km,
        batteryPercent: row.battery_percent,
        chargerGiven: row.charger_given,
        helmetGiven: row.helmet_given,
        note: row.note,
        handedOverBy: row.handed_over_by,
        handedOverAt: row.created_at,
        files: row.files
    };
}

async function openFile({ applicationId, fileId }) {
    const file = await handoverRepository.findFile(pool, {
        applicationId: parseId(applicationId, 'applicationId'),
        fileId: parseId(fileId, 'fileId')
    });

    if (!file) {
        throw new AppError('File not found', 404);
    }

    return { mimeType: file.mime_type, stream: fileStore.read(file.storage_key) };
}

module.exports = { listAvailableBikes, handOverBike, getHandover, openFile };
