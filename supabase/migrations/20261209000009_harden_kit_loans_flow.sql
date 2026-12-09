-- Endurece el flujo de préstamo de kits.
--
-- 1. Editar una solicitud ya cerrada (devuelta o cancelada) sin cambiar su estado
--    dejaba el kit como disponible aunque estuviera prestado a otro cliente.
-- 2. Nada en la base impedía dos préstamos activos del mismo kit: bastaba con que un
--    gestor cambiara a mano loan_kits.status.
-- 3. El solicitante no podía cancelar su propia solicitud pendiente.
-- 4. Un préstamo entregado no se podía extender.
-- 5. La cancelación no registraba quién ni por qué, y la devolución no registraba el
--    estado en que volvió el kit.

-- ---------------------------------------------------------------------------
-- Columnas nuevas
-- ---------------------------------------------------------------------------

ALTER TABLE public.kit_loan_requests
    ADD COLUMN IF NOT EXISTS cancelled_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS cancel_note text,
    ADD COLUMN IF NOT EXISTS return_condition text,
    ADD COLUMN IF NOT EXISTS extension_count integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS last_extended_at timestamptz;

ALTER TABLE public.kit_loan_requests
    DROP CONSTRAINT IF EXISTS kit_loan_requests_return_condition_check;
ALTER TABLE public.kit_loan_requests
    ADD CONSTRAINT kit_loan_requests_return_condition_check
    CHECK (return_condition IS NULL OR return_condition IN ('ok', 'damaged', 'incomplete'));

-- ---------------------------------------------------------------------------
-- Un solo préstamo activo por kit
-- ---------------------------------------------------------------------------

CREATE UNIQUE INDEX IF NOT EXISTS uq_kit_loan_requests_active_kit
    ON public.kit_loan_requests(kit_id)
    WHERE status IN ('pending_dispatch', 'delivered');

-- ---------------------------------------------------------------------------
-- Máquina de estados de las solicitudes
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.sync_kit_loan_request_state()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_kit_status text;
    v_kit_name text;
    v_kit_number text;
    v_client_name text;
    v_delivered_at timestamptz;
BEGIN
    IF NEW.requested_days IS NULL OR NEW.requested_days <= 0 THEN
        RAISE EXCEPTION 'La cantidad de días de préstamo debe ser mayor a cero';
    END IF;

    IF NEW.delivery_lat_snapshot IS NULL OR NEW.delivery_lng_snapshot IS NULL THEN
        RAISE EXCEPTION 'Debes confirmar una ubicación GPS válida para el préstamo';
    END IF;

    IF NEW.delivery_lat_snapshot < -90 OR NEW.delivery_lat_snapshot > 90 OR NEW.delivery_lng_snapshot < -180 OR NEW.delivery_lng_snapshot > 180 THEN
        RAISE EXCEPTION 'Las coordenadas GPS del préstamo están fuera de rango';
    END IF;

    SELECT k.status, k.kit_name, k.kit_number
    INTO v_kit_status, v_kit_name, v_kit_number
    FROM public.loan_kits k
    WHERE k.id = NEW.kit_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'El kit solicitado no existe';
    END IF;

    SELECT c.name
    INTO v_client_name
    FROM public.clients c
    WHERE c.id = NEW.client_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'El cliente seleccionado no existe';
    END IF;

    NEW.kit_name_snapshot = COALESCE(NULLIF(trim(COALESCE(NEW.kit_name_snapshot, '')), ''), v_kit_name);
    NEW.kit_number_snapshot = COALESCE(NULLIF(trim(COALESCE(NEW.kit_number_snapshot, '')), ''), v_kit_number);
    NEW.client_name_snapshot = COALESCE(NULLIF(trim(COALESCE(NEW.client_name_snapshot, '')), ''), v_client_name);
    NEW.updated_at = now();

    IF TG_OP = 'INSERT' THEN
        NEW.status = COALESCE(NEW.status, 'pending_dispatch');
        NEW.requested_at = COALESCE(NEW.requested_at, now());

        IF NEW.status <> 'pending_dispatch' THEN
            RAISE EXCEPTION 'Las solicitudes nuevas deben iniciar como pendientes de despacho';
        END IF;

        IF v_kit_status <> 'available' THEN
            RAISE EXCEPTION 'El kit % no está disponible para préstamo', v_kit_number;
        END IF;

        UPDATE public.loan_kits
        SET status = 'reserved', updated_at = now()
        WHERE id = NEW.kit_id;

        RETURN NEW;
    END IF;

    IF NEW.kit_id <> OLD.kit_id THEN
        RAISE EXCEPTION 'No se puede cambiar el kit de una solicitud existente';
    END IF;

    IF OLD.status IN ('returned', 'cancelled') AND NEW.status <> OLD.status THEN
        RAISE EXCEPTION 'No se puede reabrir una solicitud cerrada';
    END IF;

    IF NEW.status = OLD.status THEN
        -- Solo una solicitud activa manda sobre el estado del kit. Una cerrada ya no
        -- tiene nada que decir: el kit puede estar prestado a otro cliente.
        IF NEW.status = 'pending_dispatch' AND v_kit_status <> 'reserved' THEN
            UPDATE public.loan_kits SET status = 'reserved', updated_at = now() WHERE id = NEW.kit_id;
        ELSIF NEW.status = 'delivered' AND v_kit_status <> 'loaned' THEN
            UPDATE public.loan_kits SET status = 'loaned', updated_at = now() WHERE id = NEW.kit_id;
        END IF;

        IF NEW.status = 'delivered' AND NEW.due_at IS NULL THEN
            v_delivered_at := COALESCE(NEW.delivered_at, OLD.delivered_at, now());
            NEW.delivered_at = COALESCE(NEW.delivered_at, v_delivered_at);
            NEW.due_at = v_delivered_at + make_interval(days => NEW.requested_days);
        END IF;

        RETURN NEW;
    END IF;

    CASE OLD.status
        WHEN 'pending_dispatch' THEN
            IF NEW.status = 'delivered' THEN
                v_delivered_at := COALESCE(NEW.delivered_at, now());
                NEW.delivered_at = v_delivered_at;
                NEW.due_at = COALESCE(NEW.due_at, v_delivered_at + make_interval(days => NEW.requested_days));
                NEW.delivered_by = COALESCE(NEW.delivered_by, auth.uid());
                NEW.cancelled_at = NULL;

                UPDATE public.loan_kits
                SET status = 'loaned', updated_at = now()
                WHERE id = NEW.kit_id;
            ELSIF NEW.status = 'cancelled' THEN
                NEW.cancelled_at = COALESCE(NEW.cancelled_at, now());
                NEW.cancelled_by = COALESCE(NEW.cancelled_by, auth.uid());

                UPDATE public.loan_kits
                SET status = 'available', updated_at = now()
                WHERE id = NEW.kit_id;
            ELSE
                RAISE EXCEPTION 'Transición inválida desde pendiente de despacho a %', NEW.status;
            END IF;
        WHEN 'delivered' THEN
            IF NEW.status = 'returned' THEN
                NEW.returned_at = COALESCE(NEW.returned_at, now());
                NEW.returned_by = COALESCE(NEW.returned_by, auth.uid());
                NEW.return_condition = COALESCE(NEW.return_condition, 'ok');

                UPDATE public.loan_kits
                SET status = 'available', updated_at = now()
                WHERE id = NEW.kit_id;
            ELSE
                RAISE EXCEPTION 'Transición inválida desde entregado a %', NEW.status;
            END IF;
        ELSE
            RAISE EXCEPTION 'Transición inválida desde % a %', OLD.status, NEW.status;
    END CASE;

    RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- El estado del kit solo lo mueve el flujo de solicitudes
-- ---------------------------------------------------------------------------

-- A mano (pantalla o API) solo se puede activar o desactivar un kit libre. Reservado
-- y prestado los pone el trigger de solicitudes, que corre un nivel más adentro
-- (pg_trigger_depth() > 1).
CREATE OR REPLACE FUNCTION public.guard_loan_kit_status()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status NOT IN ('available', 'inactive') THEN
            RAISE EXCEPTION 'Un kit nuevo solo puede registrarse como disponible o inactivo';
        END IF;
        RETURN NEW;
    END IF;

    IF NEW.status IS NOT DISTINCT FROM OLD.status OR pg_trigger_depth() > 1 THEN
        RETURN NEW;
    END IF;

    IF NOT (OLD.status IN ('available', 'inactive') AND NEW.status IN ('available', 'inactive')) THEN
        RAISE EXCEPTION 'El estado reservado o prestado de un kit solo cambia al despachar, devolver o cancelar su solicitud';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.kit_loan_requests r
        WHERE r.kit_id = NEW.id
          AND r.status IN ('pending_dispatch', 'delivered')
    ) THEN
        RAISE EXCEPTION 'El kit % tiene una solicitud activa', NEW.kit_number;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_loan_kits_guard_status ON public.loan_kits;
CREATE TRIGGER trg_loan_kits_guard_status
BEFORE INSERT OR UPDATE OF status ON public.loan_kits
FOR EACH ROW
EXECUTE FUNCTION public.guard_loan_kit_status();

-- ---------------------------------------------------------------------------
-- Cancelar: el gestor o quien pidió el kit, mientras no se haya despachado
-- ---------------------------------------------------------------------------

-- Es una función y no una política de UPDATE para el solicitante: una política le
-- dejaría cambiar cualquier columna de su solicitud al mismo tiempo que la cancela.
CREATE OR REPLACE FUNCTION public.cancel_kit_loan_request(p_request_id uuid, p_note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_request public.kit_loan_requests%ROWTYPE;
BEGIN
    SELECT * INTO v_request
    FROM public.kit_loan_requests
    WHERE id = p_request_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'La solicitud no existe';
    END IF;

    IF NOT (
        public.auth_user_has_permission('MANAGE_KIT_LOANS')
        OR (v_request.requester_id = auth.uid() AND public.auth_user_has_permission('REQUEST_KIT_LOANS'))
    ) THEN
        RAISE EXCEPTION 'No tienes permisos para cancelar esta solicitud';
    END IF;

    IF v_request.status <> 'pending_dispatch' THEN
        RAISE EXCEPTION 'Solo se pueden cancelar solicitudes pendientes de despacho';
    END IF;

    UPDATE public.kit_loan_requests
    SET status = 'cancelled',
        cancelled_by = auth.uid(),
        cancel_note = NULLIF(trim(COALESCE(p_note, '')), '')
    WHERE id = p_request_id;
END;
$$;

-- ---------------------------------------------------------------------------
-- Extender un préstamo entregado
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.extend_kit_loan(p_request_id uuid, p_extra_days integer)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_request public.kit_loan_requests%ROWTYPE;
    v_due_at timestamptz;
BEGIN
    IF NOT public.auth_user_has_permission('MANAGE_KIT_LOANS') THEN
        RAISE EXCEPTION 'No tienes permisos para extender préstamos';
    END IF;

    IF p_extra_days IS NULL OR p_extra_days <= 0 OR p_extra_days > 90 THEN
        RAISE EXCEPTION 'La extensión debe ser de 1 a 90 días';
    END IF;

    SELECT * INTO v_request
    FROM public.kit_loan_requests
    WHERE id = p_request_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'La solicitud no existe';
    END IF;

    IF v_request.status <> 'delivered' THEN
        RAISE EXCEPTION 'Solo se pueden extender préstamos entregados';
    END IF;

    v_due_at := COALESCE(v_request.due_at, now()) + make_interval(days => p_extra_days);

    UPDATE public.kit_loan_requests
    SET requested_days = requested_days + p_extra_days,
        due_at = v_due_at,
        extension_count = extension_count + 1,
        last_extended_at = now()
    WHERE id = p_request_id;

    RETURN v_due_at;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_kit_loan_request(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.extend_kit_loan(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_kit_loan_request(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.extend_kit_loan(uuid, integer) TO authenticated;
