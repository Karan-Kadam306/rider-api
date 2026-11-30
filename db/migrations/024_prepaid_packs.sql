-- Prepaid riders pay for packs instead of daily rent and per-KM energy:
--   rider_prepaid_packs  each weekly pack or KM top-up a rider has paid for. Price and KM are copied
--                        from the pack on sale, so a later price change never alters a bought pack
--   prepaid_bike_locks   a bike locked because its rider's pack ran out of days or KM
--   rider_payments       pack payments after onboarding belong to the rider, not to an application
-- A rider's cycle runs 7 days from riders.rent_start_date; a weekly pack covers one whole cycle.
-- Apply with: npm run db:migrate

BEGIN;

ALTER TABLE public.rider_payments ALTER COLUMN application_id DROP NOT NULL;

ALTER TABLE public.rider_payments ADD CONSTRAINT rider_payments_deposit_application_check
    CHECK (((purpose <> 'Deposit'::text) OR (application_id IS NOT NULL)));

-- At most one open pack order per rider after onboarding, so a double tap cannot start two.
CREATE UNIQUE INDEX idx_rider_payments_open_pack ON public.rider_payments USING btree (rider_id)
    WHERE ((status = 'Created'::text) AND (application_id IS NULL));

CREATE TABLE public.rider_prepaid_packs (
    rider_pack_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    rider_id character varying(30) NOT NULL REFERENCES public.riders(rider_id),
    pack_id bigint NOT NULL REFERENCES public.prepaid_packs(pack_id),
    kind text NOT NULL,
    name character varying(100) NOT NULL,
    km_included integer NOT NULL,
    price numeric(10,2) NOT NULL,
    starts_on date NOT NULL,
    ends_on date NOT NULL,
    payment_id bigint NOT NULL UNIQUE REFERENCES public.rider_payments(payment_id),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT rider_prepaid_packs_kind_check CHECK ((kind = ANY (ARRAY['Weekly'::text, 'TopUp'::text]))),
    CONSTRAINT rider_prepaid_packs_amounts_check CHECK (((km_included > 0) AND (price > (0)::numeric))),
    CONSTRAINT rider_prepaid_packs_dates_check CHECK (((ends_on >= starts_on) AND (ends_on <= (starts_on + 6))))
);

-- One weekly pack per cycle.
CREATE UNIQUE INDEX idx_rider_prepaid_packs_weekly ON public.rider_prepaid_packs USING btree (rider_id, starts_on)
    WHERE (kind = 'Weekly'::text);
CREATE INDEX idx_rider_prepaid_packs_rider ON public.rider_prepaid_packs USING btree (rider_id, starts_on);

-- A lock is open until released_at is set. It is Failed until the IoT call succeeds, and the next
-- sync retries it.
CREATE TABLE public.prepaid_bike_locks (
    lock_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    rider_id character varying(30) NOT NULL REFERENCES public.riders(rider_id),
    bike_id bigint NOT NULL REFERENCES public.bikes(bike_id),
    reason text NOT NULL,
    status text DEFAULT 'Failed'::text NOT NULL,
    lock_ref text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    released_at timestamp with time zone,
    release_reason character varying(100),
    CONSTRAINT prepaid_bike_locks_reason_check CHECK ((reason = ANY (ARRAY['NoWeeklyPack'::text, 'KmUsedUp'::text]))),
    CONSTRAINT prepaid_bike_locks_status_check CHECK ((status = ANY (ARRAY['Locked'::text, 'Failed'::text]))),
    CONSTRAINT prepaid_bike_locks_released_check CHECK (((released_at IS NULL) = (release_reason IS NULL)))
);

CREATE UNIQUE INDEX idx_prepaid_bike_locks_open ON public.prepaid_bike_locks USING btree (rider_id)
    WHERE (released_at IS NULL);
CREATE INDEX idx_prepaid_bike_locks_bike ON public.prepaid_bike_locks USING btree (bike_id)
    WHERE (released_at IS NULL);

COMMIT;
