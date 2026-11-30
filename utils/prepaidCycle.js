// Prepaid cycles and pack KM. Dates are YYYY-MM-DD strings in IST.

function addDays(date, days) {
    const result = new Date(`${date}T00:00:00.000Z`);
    result.setUTCDate(result.getUTCDate() + days);
    return result.toISOString().slice(0, 10);
}

function daysBetween(fromDate, toDate) {
    return Math.round((Date.parse(`${toDate}T00:00:00.000Z`) - Date.parse(`${fromDate}T00:00:00.000Z`)) / 86400000);
}

const round = value => Math.round(value * 100) / 100;

// The 7-day cycle that holds date. Cycles run back to back from the rider's rent start date.
function cycleOn(rentStartDate, date) {
    const startsOn = addDays(rentStartDate, Math.floor(daysBetween(rentStartDate, date) / 7) * 7);
    return { startsOn, endsOn: addDays(startsOn, 6) };
}

// How one cycle's KM used its packs. Each day's KM comes off the weekly pack first, then off the
// top-ups valid that day, the one ending soonest first. KM no pack covered is kmOver. What a top-up
// has left is lost when it ends, so kmRemaining counts only top-ups still valid today.
// packs: [{ kind, kmIncluded, startsOn, endsOn }]; dailyKm: [{ date, km }].
function packUsage({ packs, dailyKm, today }) {
    const weekly = packs.find(pack => pack.kind === 'Weekly');
    const topUps = packs
        .filter(pack => pack.kind === 'TopUp')
        .map(pack => ({ ...pack, left: pack.kmIncluded }))
        .sort((a, b) => a.endsOn.localeCompare(b.endsOn));

    let weeklyLeft = weekly?.kmIncluded ?? 0;
    let kmUsed = 0;
    let kmOver = 0;

    for (const { date, km } of [...dailyKm].sort((a, b) => a.date.localeCompare(b.date))) {
        let rest = km;
        kmUsed += km;

        const fromWeekly = Math.min(rest, weeklyLeft);
        weeklyLeft -= fromWeekly;
        rest -= fromWeekly;

        for (const topUp of topUps) {
            if (rest <= 0) {
                break;
            }

            if (date >= topUp.startsOn && date <= topUp.endsOn) {
                const taken = Math.min(rest, topUp.left);
                topUp.left -= taken;
                rest -= taken;
            }
        }

        kmOver += rest;
    }

    const topUpLeft = topUps
        .filter(topUp => today >= topUp.startsOn && today <= topUp.endsOn)
        .reduce((sum, topUp) => sum + topUp.left, 0);

    return {
        kmIncluded: (weekly?.kmIncluded ?? 0) + topUps.reduce((sum, topUp) => sum + topUp.kmIncluded, 0),
        kmUsed: round(kmUsed),
        kmRemaining: round(weeklyLeft + topUpLeft),
        kmOver: round(kmOver)
    };
}

// Why a prepaid rider's bike must be locked today, or null: no weekly pack for this cycle, or every
// KM the rider can still use today is gone.
function lockReason({ hasWeeklyPack, kmRemaining }) {
    if (!hasWeeklyPack) {
        return 'NoWeeklyPack';
    }

    return kmRemaining <= 0 ? 'KmUsedUp' : null;
}

module.exports = { addDays, cycleOn, packUsage, lockReason };
