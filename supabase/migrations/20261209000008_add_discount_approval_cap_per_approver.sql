-- Tope de descuento que cada aprobador (jefe) puede autorizar.
--
-- profiles.max_discount_approval_pct:
--   NULL  -> libre (comportamiento actual, valor por defecto).
--   0-100 -> solo puede aprobar solicitudes de descuento cuyo descuento maximo no supere ese %.
--
-- La regla se aplica en la base con un trigger sobre approval_requests, asi no depende de la UI.
-- El descuento de la solicitud se toma como el mayor entre el que trae el payload y el que
-- resulta de los items actuales de la cotizacion (misma formula que convert_quotation_to_order),
-- para que un payload subestimado no permita saltarse el tope.

ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS max_discount_approval_pct numeric(5,2);

ALTER TABLE public.profiles
    DROP CONSTRAINT IF EXISTS profiles_max_discount_approval_pct_range;
ALTER TABLE public.profiles
    ADD CONSTRAINT profiles_max_discount_approval_pct_range
    CHECK (max_discount_approval_pct IS NULL OR (max_discount_approval_pct >= 0 AND max_discount_approval_pct <= 100));

COMMENT ON COLUMN public.profiles.max_discount_approval_pct IS
    'Descuento maximo (%) que esta persona puede aprobar. NULL = sin tope.';

-- Solo quien administra usuarios puede cambiar el tope (evita que alguien se suba el suyo
-- usando la politica de auto-edicion del perfil).
CREATE OR REPLACE FUNCTION public.guard_profile_discount_approval_cap()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
    if new.max_discount_approval_pct is distinct from old.max_discount_approval_pct
       and auth.uid() is not null
       and not public.auth_user_has_permission('MANAGE_USERS') then
        raise exception 'Sin permisos para cambiar el tope de aprobacion de descuento';
    end if;
    return new;
end;
$function$;

DROP TRIGGER IF EXISTS trg_guard_profile_discount_approval_cap ON public.profiles;
CREATE TRIGGER trg_guard_profile_discount_approval_cap
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_profile_discount_approval_cap();

-- Descuento maximo de una lista de items de cotizacion (misma formula que la conversion a pedido).
CREATE OR REPLACE FUNCTION public.quotation_items_max_discount_pct(p_items jsonb)
 RETURNS numeric
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
declare
    v_item jsonb;
    v_list numeric;
    v_net numeric;
    v_pct numeric;
    v_max numeric := 0;
begin
    if p_items is null or jsonb_typeof(p_items) <> 'array' then
        return 0;
    end if;

    for v_item in select value from jsonb_array_elements(p_items)
    loop
        begin
            v_list := coalesce(nullif(trim(v_item->>'price'), '')::numeric, 0);
        exception when others then
            v_list := 0;
        end;

        begin
            v_net := coalesce(
                nullif(trim(v_item->>'net_price'), '')::numeric,
                nullif(trim(v_item->>'netPrice'), '')::numeric,
                v_list
            );
        exception when others then
            v_net := v_list;
        end;

        begin
            v_pct := greatest(
                coalesce(nullif(trim(v_item->>'discount'), '')::numeric, 0),
                coalesce(nullif(trim(v_item->>'discountPct'), '')::numeric, 0),
                case when v_list > 0 then round(((v_list - v_net) / v_list) * 100, 2) else 0 end,
                0
            );
        exception when others then
            v_pct := 0;
        end;

        v_max := greatest(v_max, coalesce(v_pct, 0));
    end loop;

    return v_max;
end;
$function$;

CREATE OR REPLACE FUNCTION public.enforce_discount_approval_cap()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
    v_actor uuid := auth.uid();
    v_cap numeric;
    v_payload jsonb;
    v_payload_pct numeric := 0;
    v_items_pct numeric := 0;
    v_requested_pct numeric;
begin
    if new.status is distinct from 'approved'
       or old.status is not distinct from 'approved'
       or new.approval_type is distinct from 'extra_discount'
       or v_actor is null then
        return new;
    end if;

    select p.max_discount_approval_pct into v_cap
    from public.profiles p
    where p.id = v_actor;

    if v_cap is null then
        return new;
    end if;

    -- El payload puede venir como objeto jsonb o como texto JSON (filas antiguas).
    begin
        v_payload := to_jsonb(new.payload);
        if jsonb_typeof(v_payload) = 'string' then
            v_payload := (v_payload #>> '{}')::jsonb;
        end if;
        v_payload_pct := coalesce(nullif(trim(v_payload->>'max_discount_pct'), '')::numeric, 0);
    exception when others then
        v_payload_pct := 0;
    end;

    if new.module = 'sales' and new.entity_id is not null then
        select public.quotation_items_max_discount_pct(q.items::jsonb)
        into v_items_pct
        from public.quotations q
        where q.id::text = new.entity_id::text;
    end if;

    v_requested_pct := greatest(coalesce(v_payload_pct, 0), coalesce(v_items_pct, 0));

    if v_requested_pct > v_cap then
        raise exception 'El descuento solicitado (%) supera tu tope de aprobacion (%). Debe aprobarlo alguien con un tope mayor.',
            to_char(v_requested_pct, 'FM990.00') || '%', to_char(v_cap, 'FM990.00') || '%'
            using errcode = 'P0001';
    end if;

    return new;
end;
$function$;

DROP TRIGGER IF EXISTS trg_enforce_discount_approval_cap ON public.approval_requests;
CREATE TRIGGER trg_enforce_discount_approval_cap
    BEFORE UPDATE ON public.approval_requests
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_discount_approval_cap();
