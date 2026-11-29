import Icon from '../../components/ui/Icon';
import { formatDateTime } from '../../utils/week';

const PHOTO_LABELS = { bike: 'Bike', odometer: 'Odometer' };

// The first bike handover: which bike, the checklist at the hub and its photos.
// onView(file) opens a photo. Shown on the review page and on the rider page's Onboarding tab.
export default function HandoverPanel({ handover, onView }) {
    const yesNo = value => (value ? 'Yes' : 'No');

    return (
        <section className="card panel">
            <div className="panel__header">
                <h3 className="panel__title">Bike handover</h3>
                <span className="panel__meta">{handover.handedOverBy} · {formatDateTime(handover.handedOverAt)}</span>
            </div>
            <dl className="detail-list">
                <div>
                    <dt>Bike</dt>
                    <dd className="mono">
                        {handover.bike.registrationNumber ?? 'No registration'}
                        <div className="cell-sub">{handover.bike.chassisNumber}</div>
                    </dd>
                </div>
                <div>
                    <dt>Odometer</dt>
                    <dd>{handover.odometerKm} km</dd>
                </div>
                <div>
                    <dt>Battery</dt>
                    <dd>{handover.batteryPercent}%</dd>
                </div>
                <div>
                    <dt>Charger · Helmet</dt>
                    <dd>{yesNo(handover.chargerGiven)} · {yesNo(handover.helmetGiven)}</dd>
                </div>
                {handover.note && (
                    <div>
                        <dt>Note</dt>
                        <dd>“{handover.note}”</dd>
                    </div>
                )}
                <div>
                    <dt>Photos</dt>
                    <dd className="row-actions">
                        {handover.files.map(file => (
                            <button key={file.fileId} type="button" className="pill-button" onClick={() => onView(file)}>
                                <Icon name="file" size={15} />
                                {PHOTO_LABELS[file.kind]}
                            </button>
                        ))}
                    </dd>
                </div>
            </dl>
        </section>
    );
}
