-- Handing the first bike to an approved rider, which makes them Active and completes onboarding:
--   riders.rent_start_date             the day the first bike was handed over; later bike swaps never move it
--   rider_plans                        which plan a rider is on from which day (prepaid billing reads it later)
--   bike_handovers                     the checklist filled in at the hub when the bike is handed over
--   bike_handover_files                its photos: the bike and the odometer
--   rider_applications.completed_at    when onboarding finished
-- Existing riders start on the day of their first bike and are on Postpaid from the start of the data.
-- Apply with: npm run db:migrate

BEGIN;

ALTER TABLE public.riders ADD COLUMN rent_start_date date;

-- The day in IST, whatever the session's timezone.
UPDATE public.riders r
SET rent_start_date = first_bike.assigned_on
FROM (
    SELECT rider_id, (min(assigned_at) AT TIME ZONE 'Asia/Kolkata')::date AS assigned_on
    FROM public.bike_assignments
    GROUP BY rider_id
) first_bike
WHERE first_bike.rider_id = r.rider_id;

CREATE TABLE public.rider_plans (
    rider_plan_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    rider_id character varying(30) NOT NULL REFERENCES public.riders(rider_id),
    plan_type text NOT NULL,
    starts_on date NOT NULL,
    ends_on date,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT rider_plans_type_check CHECK ((plan_type = ANY (ARRAY['Postpaid'::text, 'Prepaid'::text]))),
    CONSTRAINT rider_plans_dates_check CHECK (((ends_on IS NULL) OR (ends_on >= starts_on)))
);

-- One current plan per rider.
CREATE UNIQUE INDEX idx_rider_plans_current ON public.rider_plans USING btree (rider_id) WHERE (ends_on IS NULL);
CREATE INDEX idx_rider_plans_rider ON public.rider_plans USING btree (rider_id, starts_on);

-- Riders still waiting for their first bike get their plan at handover.
INSERT INTO public.rider_plans (rider_id, plan_type, starts_on)
SELECT r.rider_id, 'Postpaid', DATE '2000-01-01'
FROM public.riders r
WHERE NOT EXISTS (
    SELECT 1
    FROM public.rider_applications a
    WHERE a.rider_id = r.rider_id
      AND a.status = ANY (ARRAY['Payment Pending'::text, 'Bike Pending'::text])
);

CREATE TABLE public.bike_handovers (
    handover_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    assignment_id bigint NOT NULL UNIQUE REFERENCES public.bike_assignments(assignment_id),
    application_id bigint NOT NULL UNIQUE REFERENCES public.rider_applications(application_id),
    odometer_km integer NOT NULL,
    battery_percent smallint NOT NULL,
    charger_given boolean NOT NULL,
    helmet_given boolean NOT NULL,
    note character varying(500),
    handed_over_by_user_id bigint NOT NULL REFERENCES public.users(user_id),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT bike_handovers_odometer_check CHECK (((odometer_km >= 0) AND (odometer_km <= 1000000))),
    CONSTRAINT bike_handovers_battery_check CHECK (((battery_percent >= 0) AND (battery_percent <= 100)))
);

CREATE TABLE public.bike_handover_files (
    file_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    handover_id bigint NOT NULL REFERENCES public.bike_handovers(handover_id),
    kind text NOT NULL,
    storage_key character varying(100) NOT NULL UNIQUE,
    sha256 character(64) NOT NULL,
    mime_type text NOT NULL,
    size_bytes integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT bike_handover_files_kind_check CHECK ((kind = ANY (ARRAY['bike'::text, 'odometer'::text]))),
    CONSTRAINT bike_handover_files_mime_check CHECK ((mime_type = ANY (ARRAY['image/jpeg'::text, 'image/png'::text]))),
    CONSTRAINT bike_handover_files_size_check CHECK (((size_bytes > 0) AND (size_bytes <= 5242880)))
);

CREATE INDEX idx_bike_handover_files_handover ON public.bike_handover_files USING btree (handover_id);

ALTER TABLE public.rider_applications ADD COLUMN completed_at timestamp with time zone;

COMMIT;
