const crypto = require("crypto");
const { pool } = require("../db");
const AppError = require("../errors/AppError");

const bikeRepository = require("../repositories/bikeAssignmentRepository");
const idempotencyRepository = require("../repositories/idempotencyRepository");
const applicationReviewRepository = require("../repositories/applicationReviewRepository");

// Assigns a bike to a rider with idempotency support to prevent duplicate assignments.
function createError(message, statusCode) {
    return new AppError(message, statusCode);
}

// Generates a unique hash for the request based on bikeId and riderId to ensure idempotency.
function createRequestHash(bikeId, riderId) {
    const request = JSON.stringify({
        bikeId: String(bikeId),
        riderId: String(riderId)
    });

    return crypto.createHash("sha256")
        .update(request)
        .digest("hex");
}

// Replays a saved result for a previously processed request, ensuring that the same idempotency key is not reused with different request data.
function replaySavedResult(saved, requestHash) {
    if (saved.request_hash !== requestHash) {
        throw createError(
            "Idempotency key reused with different request data",
            422
        );
    }

    if (saved.status !== "done") {
        throw createError("Request is still processing", 409);
    }

    return {
        statusCode: saved.response_status,
        body: saved.response_body,
        replayed: true
    };
}

// Finds a saved result for a given clientId and idempotency key, allowing the service to return the same response for repeated requests with the same key.
async function findSavedResult(clientId, key) {
    const result = await pool.query(
        `SELECT request_hash, status, response_status, response_body
         FROM idempotency_keys
         WHERE client_id = $1 AND key = $2`,
        [clientId, key]
    );

    return result.rows[0] ?? null;
}

// Assigns a bike to a rider with idempotency support to prevent duplicate assignments.
async function assignBike({
    bikeId,
    riderId,
    clientId,
    idempotencyKey
}) {
    if (
        bikeId == null ||
        !String(bikeId).trim() ||
        riderId == null ||
        !String(riderId).trim() ||
        !clientId ||
        !idempotencyKey
    ) {
        throw createError(
            "bikeId, riderId, clientId and idempotencyKey are required",
            400
        );
    }

    const requestHash = createRequestHash(bikeId, riderId);
    const client = await pool.connect();

    let transactionStarted = false;
    let connectionReleased = false;

    // Start a database transaction to ensure that the bike assignment operation is atomic and can be rolled back in case of errors.
    try {
        await client.query("BEGIN");
        transactionStarted = true;

        const saved = await idempotencyRepository.findByKey(
            client,
            clientId,
            idempotencyKey
        );

        if (saved) {
            await client.query("ROLLBACK");
            transactionStarted = false;

            return replaySavedResult(saved, requestHash);
        }

        await idempotencyRepository.insertKey(
            client,
            clientId,
            idempotencyKey,
            requestHash
        );

        // Lock the bike while checking and assigning it.
        const bike = await bikeRepository.findBikeForUpdate(
            client,
            bikeId
        );

        if (!bike) {
            throw createError("Bike not found", 404);
        }

        if (bike.status !== "Available") {
            throw createError("Bike is not available", 409);
        }

        // Lock the rider so two bikes cannot be assigned at the same time.
        const riderResult = await client.query(
            `SELECT rider_id, status
             FROM riders
             WHERE rider_id = $1
             FOR UPDATE`,
            [riderId]
        );

        if (riderResult.rowCount === 0) {
            throw createError("Rider not found", 404);
        }

        if (riderResult.rows[0].status === "Terminated") {
            throw createError("Cannot assign a bike to a terminated rider", 409);
        }

        // A rider still onboarding gets their first bike from the Bike tab, with the handover checklist.
        const application = await applicationReviewRepository.findByRiderId(client, { riderId });

        if (application && ["Payment Pending", "Bike Pending"].includes(application.status)) {
            throw createError(
                "This rider is still onboarding. Hand over their first bike from the Bike tab",
                409
            );
        }

        // A rider can hold only one bike at a time.
        const activeAssignment =
            await bikeRepository.findActiveAssignmentByRider(
                client,
                riderId
            );

        if (activeAssignment) {
            throw createError(
                "Rider already has an active bike. Return it before assigning a new one",
                409
            );
        }

        const assignment = await bikeRepository.createAssignment(
            client,
            bikeId,
            riderId
        );

        await bikeRepository.markBikeAssigned(client, bikeId);

        const responseBody = {
            message: "Bike assigned successfully",
            assignment
        };

        // Save the original response in the same transaction.
        await idempotencyRepository.saveResult(
            client,
            clientId,
            idempotencyKey,
            201,
            responseBody
        );

        await client.query("COMMIT");
        transactionStarted = false;

        return {
            statusCode: 201,
            body: responseBody,
            replayed: false
        };
    } catch (error) {
        if (transactionStarted) {
            try {
                await client.query("ROLLBACK");
                transactionStarted = false;
            } catch (rollbackError) {
                client.release(rollbackError);
                connectionReleased = true;
            }
        }

        // A duplicate idempotency key must be resolved after rollback.
        if (
            !connectionReleased &&
            error.code === "23505" &&
            error.constraint === "idempotency_keys_pkey"
        ) {
            const saved = await findSavedResult(
                clientId,
                idempotencyKey
            );

            if (saved) {
                return replaySavedResult(saved, requestHash);
            }

            throw createError(
                "Unable to resolve the previous request. Retry with the same key.",
                503
            );
        }

        throw error;
    } finally {
        if (!connectionReleased) {
            client.release();
        }
    }
}

module.exports = { assignBike };
