// Queries behind the first bike handover at the hub: the bikes on offer, the checklist and its photos.

// Available bikes at one hub for the handover picker. search matches the registration or VIN.
async function findAvailableBikesInHub(client, { hubId, search, limit }) {
    const result = await client.query(
        `SELECT bike_id::int AS bike_id, registration_number, chassis_number
         FROM bikes
         WHERE hub_id = $1
           AND status = 'Available'
           AND ($2::text IS NULL OR registration_number ILIKE $2 OR chassis_number ILIKE $2)
         ORDER BY registration_number NULLS LAST, bike_id
         LIMIT $3`,
        [hubId, search, limit]
    );

    return result.rows;
}

async function insertHandover(client, {
    assignmentId,
    applicationId,
    odometerKm,
    batteryPercent,
    chargerGiven,
    helmetGiven,
    note,
    userId
}) {
    const result = await client.query(
        `INSERT INTO bike_handovers
            (assignment_id, application_id, odometer_km, battery_percent, charger_given, helmet_given, note, handed_over_by_user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING handover_id::int AS handover_id`,
        [assignmentId, applicationId, odometerKm, batteryPercent, chargerGiven, helmetGiven, note, userId]
    );

    return result.rows[0];
}

async function insertHandoverFile(client, { handoverId, kind, storageKey, sha256, mimeType, sizeBytes }) {
    await client.query(
        `INSERT INTO bike_handover_files (handover_id, kind, storage_key, sha256, mime_type, size_bytes)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [handoverId, kind, storageKey, sha256, mimeType, sizeBytes]
    );
}

// The handover of an application, with its bike, who did it and its photos (without storage keys).
async function findByApplication(client, { applicationId }) {
    const result = await client.query(
        `SELECT bh.handover_id::int AS handover_id,
                bh.odometer_km,
                bh.battery_percent,
                bh.charger_given,
                bh.helmet_given,
                bh.note,
                bh.created_at,
                u.name AS handed_over_by,
                b.bike_id::int AS bike_id,
                b.registration_number,
                b.chassis_number,
                COALESCE((
                    SELECT json_agg(json_build_object('fileId', f.file_id, 'kind', f.kind, 'mimeType', f.mime_type) ORDER BY f.file_id)
                    FROM bike_handover_files f
                    WHERE f.handover_id = bh.handover_id
                ), '[]'::json) AS files
         FROM bike_handovers bh
         JOIN bike_assignments ba ON ba.assignment_id = bh.assignment_id
         JOIN bikes b ON b.bike_id = ba.bike_id
         JOIN users u ON u.user_id = bh.handed_over_by_user_id
         WHERE bh.application_id = $1`,
        [applicationId]
    );

    return result.rows[0] ?? null;
}

// One handover photo, only if it belongs to this application.
async function findFile(client, { applicationId, fileId }) {
    const result = await client.query(
        `SELECT f.storage_key, f.mime_type
         FROM bike_handover_files f
         JOIN bike_handovers bh ON bh.handover_id = f.handover_id
         WHERE bh.application_id = $1
           AND f.file_id = $2`,
        [applicationId, fileId]
    );

    return result.rows[0] ?? null;
}

module.exports = {
    findAvailableBikesInHub,
    insertHandover,
    insertHandoverFile,
    findByApplication,
    findFile
};
