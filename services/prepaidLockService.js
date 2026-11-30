const { pool } = require('../db');
const prepaidLockRepository = require('../repositories/prepaidLockRepository');
const escalationRepository = require('../repositories/escalationRepository');
const iotLockClient = require('./integrations/iotLockClient');
const { findPackState } = require('./prepaidPackService');
const { todayInIst } = require('./billingService');

// Locks a prepaid rider's bike when this cycle has no weekly pack or its KM is used up, and unlocks
// it once they pay. Escalations lock bikes too, so the bike is only unlocked when neither holds it.
// IoT calls run outside any transaction; a failed call leaves the lock open for the next sync.

async function lock(riderId, bikeId, reason) {
    const lockId = await prepaidLockRepository.insertLock(pool, { riderId, bikeId, reason });

    if (lockId) {
        await retryLock({ lock_id: lockId, bike_id: bikeId });
    }
}

async function retryLock(openLock) {
    try {
        const { lockRef } = await iotLockClient.lockBike(openLock.bike_id);
        await prepaidLockRepository.markLocked(pool, { lockId: openLock.lock_id, lockRef });
    } catch {
        // Stays Failed; the next sync tries again.
    }
}

// Ends pack locks on one bike. The bike is unlocked unless an escalation still holds it; a lock whose
// IoT call never worked has nothing to unlock. Returns false if the unlock call failed.
async function release(openLocks, reason) {
    const bikeId = openLocks[0].bike_id;
    const heldByEscalation = (await escalationRepository.findLockedByBike(pool, { bikeId })).length > 0;

    if (!heldByEscalation && openLocks.some(openLock => openLock.status === 'Locked')) {
        try {
            await iotLockClient.unlockBike(bikeId);
        } catch {
            return false;
        }
    }

    await prepaidLockRepository.release(pool, { lockIds: openLocks.map(openLock => openLock.lock_id), reason });
    return true;
}

// Brings one rider's lock in line with their packs. Returns what it did: locked, unlocked, failed or
// null for no change.
async function syncRider(riderId) {
    const state = await findPackState(pool, { riderId, today: todayInIst() });
    const bikeId = state.rider?.bike_id ?? null;
    const reason = state.prepaid && state.rider.status === 'Active' && bikeId ? state.lockReason : null;
    let openLock = await prepaidLockRepository.findOpen(pool, { riderId });

    // The rider has another bike now: the old one is no longer theirs to keep locked.
    if (openLock && openLock.bike_id !== bikeId) {
        if (!await release([openLock], 'Bike changed')) {
            return 'failed';
        }

        openLock = null;
    }

    if (reason && !openLock) {
        await lock(riderId, bikeId, reason);
    } else if (reason && openLock.status === 'Failed') {
        await retryLock(openLock);
    } else if (!reason && openLock) {
        return await release([openLock], 'Pack paid') ? 'unlocked' : 'failed';
    } else {
        return null;
    }

    const after = await prepaidLockRepository.findOpen(pool, { riderId });
    return after?.status === 'Locked' ? 'locked' : 'failed';
}

// Syncs every prepaid rider. Run once a day after the Daily KM import (npm run prepaid:sync-locks).
// One rider failing does not stop the others.
async function syncAll() {
    const riderIds = await prepaidLockRepository.findRidersToSync(pool);
    const result = { checked: riderIds.length, locked: [], unlocked: [], failed: [] };

    for (const riderId of riderIds) {
        try {
            const outcome = await syncRider(riderId);

            if (outcome) {
                result[outcome].push(riderId);
            }
        } catch (error) {
            result.failed.push(riderId);
            console.error(`Prepaid lock sync failed for ${riderId}:`, error.message);
        }
    }

    return result;
}

// A returned bike goes to another rider, so its pack locks end. If no escalation holds it, it is
// unlocked here; otherwise the escalation release that follows unlocks it.
async function releaseForReturnedBike(bikeId) {
    const openLocks = await prepaidLockRepository.findOpenByBike(pool, { bikeId });

    if (openLocks.length > 0) {
        await release(openLocks, 'Bike returned');
    }
}

module.exports = { syncRider, syncAll, releaseForReturnedBike };
