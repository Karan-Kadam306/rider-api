const { pool } = require('../db');
const AppError = require('../errors/AppError');
const meRepository = require('../repositories/riderMeRepository');
const payoutRepository = require('../repositories/payoutRepository');
const riderPaymentRepository = require('../repositories/riderPaymentRepository');
const applicationDocumentRepository = require('../repositories/applicationDocumentRepository');
const riderProfileService = require('./riderProfileService');
const billingService = require('./billingService');

// The rider app's home and profile screens, always for the signed-in rider only. They open once
// onboarding is Completed; riders added before the app have no application and open straight away.

const DEFAULT_KM_WEEKS = 8;
const MAX_KM_WEEKS = 12;

// The signed-in rider's ID (from requireRider), or NOT_ACTIVE while onboarding is still going.
function activeRiderId(sessionRider) {
    const { riderId, account } = sessionRider;

    if (!riderId || (account.applicationStatus && account.applicationStatus !== 'Completed')) {
        throw new AppError('Your account opens once you have collected your bike', 409, 'NOT_ACTIVE');
    }

    return riderId;
}

const sumKm = records => Math.round(records.reduce((sum, record) => sum + record.dailyKm, 0) * 100) / 100;

// This week so far: what is deducted (rental, energy, escalations) and what was earned.
async function getSummary(sessionRider) {
    const riderId = activeRiderId(sessionRider);
    const [bill, [lastPayout]] = await Promise.all([
        riderProfileService.findCurrentWeekBill(riderId),
        payoutRepository.findRiderItems(pool, { riderId, limit: 1, offset: 0 })
    ]);
    const weekStart = bill.weekStart;

    return {
        weekStart,
        weekEnd: billingService.addDays(weekStart, 6),
        // Some KM still needs checking by the team; amounts show once it is done.
        requiresReview: Boolean(bill.requiresReview),
        thisWeek: bill.requiresReview ? null : {
            rental: { days: bill.rental.rentalDays, amount: bill.rental.totalRental },
            energy: { km: sumKm(bill.energy.details.filter(record => record.eligible)), amount: bill.energy.totalEnergyCharge },
            escalationCharges: bill.escalationCharges,
            totalDeductions: Math.round((bill.totalAmount + bill.escalationCharges) * 100) / 100,
            earnings: bill.earnings,
            previousBalance: bill.previousBalance,
            balanceCleared: bill.balanceCleared,
            netPayout: bill.netPayout
        },
        lastPayout: lastPayout ? { weekStart: lastPayout.week_start, netPayout: lastPayout.net_payout } : null
    };
}

// KM per week, newest first. weeks: 1 to 12, 8 if left out.
async function getWeeklyKm(sessionRider, weeks = DEFAULT_KM_WEEKS) {
    const riderId = activeRiderId(sessionRider);
    const count = Number(weeks);

    if (!Number.isSafeInteger(count) || count < 1 || count > MAX_KM_WEEKS) {
        throw new AppError(`weeks must be a whole number from 1 to ${MAX_KM_WEEKS}`, 400);
    }

    const rows = await meRepository.findWeeklyKm(pool, {
        riderId,
        lastWeekStart: billingService.currentWeekStart(),
        weeks: count
    });

    return {
        weeks: rows.map(row => ({ weekStart: row.week_start, totalKm: row.total_km, daysRidden: row.days_ridden }))
    };
}

// Who the rider is, their bike, hub, plan and deposit. ID and account numbers are masked.
async function getProfile(sessionRider) {
    const riderId = activeRiderId(sessionRider);
    const { applicationId } = sessionRider;

    const [rider, deposit, documents, bank] = await Promise.all([
        meRepository.findProfile(pool, { riderId }),
        riderPaymentRepository.findDepositByRider(pool, { riderId }),
        applicationId ? applicationDocumentRepository.findCurrentDocuments(pool, { applicationId }) : [],
        applicationId ? applicationDocumentRepository.findCurrentBankAccount(pool, { applicationId }) : null
    ]);

    return {
        riderId: rider.rider_id,
        name: rider.name,
        phone: rider.phone,
        status: rider.status,
        rentStartDate: rider.rent_start_date,
        hub: {
            name: rider.hub_name,
            address: rider.hub_address,
            city: rider.hub_city,
            contactPhone: rider.hub_contact_phone
        },
        bike: rider.assigned_at
            ?{ registrationNumber: rider.registration_number, chassisNumber: rider.chassis_number, since: rider.assigned_at }
            : null,
        plan: rider.plan_type ? { planType: rider.plan_type, since: rider.plan_starts_on } : null,
        deposit: deposit && { amount: deposit.amount, status: deposit.status, heldSince: deposit.held_since },
        documents: documents.map(row => ({
            type: row.doc_type,
            numberLast4: row.number_last4,
            expiryDate: row.expiry_date,
            reviewStatus: row.review_status
        })),
        bank: bank && { accountLast4: bank.account_last4, ifsc: bank.ifsc, holderName: bank.holder_name }
    };
}

module.exports = { activeRiderId, getSummary, getWeeklyKm, getProfile };
