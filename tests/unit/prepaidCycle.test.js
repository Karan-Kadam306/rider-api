const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { cycleOn, packUsage, lockReason } = require('../../utils/prepaidCycle');

describe('cycleOn', () => {
    it('counts 7-day cycles from the rent start date', () => {
        assert.deepEqual(cycleOn('2026-11-04', '2026-11-04'), { startsOn: '2026-11-04', endsOn: '2026-11-10' });
        assert.deepEqual(cycleOn('2026-11-04', '2026-11-10'), { startsOn: '2026-11-04', endsOn: '2026-11-10' });
        assert.deepEqual(cycleOn('2026-11-04', '2026-11-11'), { startsOn: '2026-11-11', endsOn: '2026-11-17' });
        assert.deepEqual(cycleOn('2026-12-29', '2027-01-05'), { startsOn: '2027-01-05', endsOn: '2027-01-11' });
    });
});

describe('packUsage', () => {
    const weekly = { kind: 'Weekly', kmIncluded: 400, startsOn: '2026-11-04', endsOn: '2026-11-10' };

    it('uses the weekly pack first', () => {
        const usage = packUsage({
            packs: [weekly],
            dailyKm: [{ date: '2026-11-04', km: 120.5 }, { date: '2026-11-05', km: 100 }],
            today: '2026-11-06'
        });

        assert.deepEqual(usage, { kmIncluded: 400, kmUsed: 220.5, kmRemaining: 179.5, kmOver: 0 });
    });

    it('moves on to top-ups valid that day, and loses what an ended top-up had left', () => {
        const usage = packUsage({
            packs: [
                weekly,
                { kind: 'TopUp', kmIncluded: 100, startsOn: '2026-11-06', endsOn: '2026-11-07' },
                { kind: 'TopUp', kmIncluded: 100, startsOn: '2026-11-08', endsOn: '2026-11-10' }
            ],
            dailyKm: [{ date: '2026-11-05', km: 380 }, { date: '2026-11-06', km: 50 }, { date: '2026-11-08', km: 30 }],
            today: '2026-11-08'
        });

        // 400 weekly, then 30 of the first top-up (ended with 70 left), then 30 of the second.
        assert.deepEqual(usage, { kmIncluded: 600, kmUsed: 460, kmRemaining: 70, kmOver: 0 });
    });

    it('counts KM no pack covered as over', () => {
        const usage = packUsage({ packs: [weekly], dailyKm: [{ date: '2026-11-04', km: 450 }], today: '2026-11-04' });

        assert.deepEqual(usage, { kmIncluded: 400, kmUsed: 450, kmRemaining: 0, kmOver: 50 });
    });
});

describe('lockReason', () => {
    it('locks without a weekly pack or without KM left', () => {
        assert.equal(lockReason({ hasWeeklyPack: false, kmRemaining: 0 }), 'NoWeeklyPack');
        assert.equal(lockReason({ hasWeeklyPack: true, kmRemaining: 0 }), 'KmUsedUp');
        assert.equal(lockReason({ hasWeeklyPack: true, kmRemaining: 0.5 }), null);
    });
});
