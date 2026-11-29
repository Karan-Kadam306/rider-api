import { useEffect, useRef, useState } from 'react';

import { getAvailableBikes } from '../../api/onboardingApi';
import { useApi } from '../../hooks/useApi';
import Field from '../../components/ui/Field';

const MAX_BIKE_PHOTOS = 3;
const MAX_NOTE_LENGTH = 500;
const PHOTO_TYPES = 'image/jpeg,image/png';

// The first bike, handed over at the rider's hub: pick an available bike there, fill in the
// checklist and add the photos. The API checks everything again.
// Mounted only while open. onSubmit(formData) must return a promise; its rejection is shown here.
export default function HandoverDialog({ application, onSubmit, onClose }) {
    const dialogRef = useRef(null);
    const [search, setSearch] = useState('');
    const [bikeId, setBikeId] = useState('');
    const [odometerKm, setOdometerKm] = useState('');
    const [batteryPercent, setBatteryPercent] = useState('');
    const [chargerGiven, setChargerGiven] = useState(true);
    const [helmetGiven, setHelmetGiven] = useState(true);
    const [note, setNote] = useState('');
    const [bikePhotos, setBikePhotos] = useState([]);
    const [odometerPhoto, setOdometerPhoto] = useState(null);
    const [errors, setErrors] = useState({});
    const [serverError, setServerError] = useState(null);
    const [busy, setBusy] = useState(false);

    const bikes = useApi(options => getAvailableBikes(application.applicationId, search.trim(), options), [application.applicationId, search]);

    useEffect(() => {
        dialogRef.current.showModal();
    }, []);

    function validate() {
        const found = {};

        if (!bikeId) {
            found.bikeId = 'Choose the bike';
        }

        if (!/^\d+$/.test(odometerKm)) {
            found.odometerKm = 'Enter the odometer reading in km';
        }

        if (!/^\d+$/.test(batteryPercent) || Number(batteryPercent) > 100) {
            found.batteryPercent = 'Enter the battery from 0 to 100';
        }

        if (bikePhotos.length < 1 || bikePhotos.length > MAX_BIKE_PHOTOS) {
            found.bikePhotos = `Add 1 to ${MAX_BIKE_PHOTOS} photos of the bike`;
        }

        if (!odometerPhoto) {
            found.odometerPhoto = 'Add a photo of the odometer';
        }

        return found;
    }

    async function handleSubmit(event) {
        event.preventDefault();

        const found = validate();
        setErrors(found);

        if (Object.keys(found).length) {
            return;
        }

        const form = new FormData();
        form.append('bikeId', bikeId);
        form.append('odometerKm', odometerKm);
        form.append('batteryPercent', batteryPercent);
        form.append('chargerGiven', String(chargerGiven));
        form.append('helmetGiven', String(helmetGiven));

        if (note.trim()) {
            form.append('note', note.trim());
        }

        bikePhotos.forEach(photo => form.append('bike', photo));
        form.append('odometer', odometerPhoto);

        setBusy(true);
        setServerError(null);

        try {
            await onSubmit(form);
        } catch (error) {
            // Stay open with the error; on success the parent unmounts this dialog.
            setServerError(error.message);
            setBusy(false);
        }
    }

    function handleCancel(event) {
        event.preventDefault();

        if (!busy) {
            onClose();
        }
    }

    const clearError = field => setErrors(current => ({ ...current, [field]: undefined }));
    const hubName = bikes.data?.hub.name ?? application.hub?.name;

    return (
        <dialog ref={dialogRef} className="dialog dialog--wide" onCancel={handleCancel}>
            <form onSubmit={handleSubmit} noValidate>
                <h3 className="dialog__title">Hand over a bike</h3>
                <p className="cell-sub">
                    The rider becomes Active and their rent starts today. Only bikes available at {hubName ?? 'the rider’s hub'} are listed;
                    move a bike there first from the Bikes page if needed.
                </p>

                {serverError && <p className="form-alert" role="alert">{serverError}</p>}

                <Field label="Find a bike">
                    <input
                        type="search"
                        value={search}
                        onChange={event => setSearch(event.target.value)}
                        placeholder="Registration or VIN"
                    />
                </Field>

                <Field label="Bike" error={errors.bikeId}>
                    <select
                        value={bikeId}
                        onChange={event => {
                            setBikeId(event.target.value);
                            clearError('bikeId');
                        }}
                    >
                        <option value="">
                            {bikes.loading ? 'Loading bikes…' : bikes.data?.bikes.length ? 'Choose a bike…' : 'No available bikes at this hub'}
                        </option>
                        {bikes.data?.bikes.map(bike => (
                            <option key={bike.bikeId} value={bike.bikeId}>
                                {bike.registrationNumber ?? 'No registration'} · {bike.chassisNumber}
                            </option>
                        ))}
                    </select>
                </Field>
                {bikes.error && <p className="form-alert" role="alert">{bikes.error.message}</p>}

                <div className="form-row">
                    <Field label="Odometer (km)" error={errors.odometerKm}>
                        <input
                            type="text"
                            inputMode="numeric"
                            value={odometerKm}
                            onChange={event => {
                                setOdometerKm(event.target.value.trim());
                                clearError('odometerKm');
                            }}
                        />
                    </Field>
                    <Field label="Battery (%)" error={errors.batteryPercent}>
                        <input
                            type="text"
                            inputMode="numeric"
                            value={batteryPercent}
                            onChange={event => {
                                setBatteryPercent(event.target.value.trim());
                                clearError('batteryPercent');
                            }}
                        />
                    </Field>
                </div>

                <Field label="Given with the bike">
                    <div className="review-steps">
                        <label className="checkbox">
                            <input type="checkbox" checked={chargerGiven} onChange={event => setChargerGiven(event.target.checked)} />
                            Charger
                        </label>
                        <label className="checkbox">
                            <input type="checkbox" checked={helmetGiven} onChange={event => setHelmetGiven(event.target.checked)} />
                            Helmet
                        </label>
                    </div>
                </Field>

                <Field label={`Bike photos (1 to ${MAX_BIKE_PHOTOS})`} error={errors.bikePhotos}>
                    <input
                        type="file"
                        accept={PHOTO_TYPES}
                        multiple
                        onChange={event => {
                            setBikePhotos([...event.target.files]);
                            clearError('bikePhotos');
                        }}
                    />
                </Field>

                <Field label="Odometer photo" error={errors.odometerPhoto}>
                    <input
                        type="file"
                        accept={PHOTO_TYPES}
                        onChange={event => {
                            setOdometerPhoto(event.target.files[0] ?? null);
                            clearError('odometerPhoto');
                        }}
                    />
                </Field>

                <Field label="Note (optional)">
                    <textarea
                        rows={2}
                        maxLength={MAX_NOTE_LENGTH}
                        value={note}
                        onChange={event => setNote(event.target.value)}
                        placeholder="e.g. Small scratch on the left mirror"
                    />
                </Field>

                <div className="dialog__actions">
                    <button type="button" className="button button--secondary" disabled={busy} onClick={onClose}>
                        Cancel
                    </button>
                    <button type="submit" className="button" disabled={busy}>
                        {busy ? 'Saving…' : 'Hand over bike'}
                    </button>
                </div>
            </form>
        </dialog>
    );
}
