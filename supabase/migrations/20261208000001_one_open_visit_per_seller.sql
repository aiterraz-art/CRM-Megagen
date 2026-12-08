-- A double tap on check-in from a slow phone created two or more open visits for the
-- same seller. Closing one left the others running, so the timer kept counting and the
-- supervisor had to force-close the rest. The database now allows one open visit per seller.

-- Keep each seller's most recent open visit and cancel the extra ones (cancelled visits
-- are left out of every visit count).
WITH ranked AS (
    SELECT id,
           row_number() OVER (PARTITION BY sales_rep_id ORDER BY check_in_time DESC, id DESC) AS rn
    FROM public.visits
    WHERE status = 'in_progress'
      AND sales_rep_id IS NOT NULL
)
UPDATE public.visits v
SET status = 'cancelled',
    check_out_time = coalesce(v.check_out_time, v.check_in_time),
    notes = coalesce(nullif(v.notes, '') || ' · ', '') || 'Visita duplicada cancelada automáticamente'
FROM ranked r
WHERE v.id = r.id
  AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS visits_one_in_progress_per_seller
    ON public.visits (sales_rep_id)
    WHERE status = 'in_progress';
