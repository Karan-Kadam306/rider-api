// Locks the bikes of prepaid riders whose cycle has no weekly pack or whose pack KM is used up, and
// unlocks the ones who have paid since. Schedule it once a day, after the Daily KM import.
// Usage: npm run prepaid:sync-locks
const { pool } = require('../db');
const { syncAll } = require('../services/prepaidLockService');

async function main() {
    try {
        const result = await syncAll();

        console.log(`Checked ${result.checked} rider(s).`);
        console.log(`Locked: ${result.locked.join(', ') || 'none'}`);
        console.log(`Unlocked: ${result.unlocked.join(', ') || 'none'}`);
        console.log(`Failed: ${result.failed.join(', ') || 'none'}`);
        process.exitCode = result.failed.length ? 1 : 0;
    } finally {
        await pool.end();
    }
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 2;
});
