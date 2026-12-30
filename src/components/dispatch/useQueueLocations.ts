import { useEffect, useRef, useState } from 'react';
import { supabase } from '../../services/supabase';
import { GeocodeResult, geocodeAddress } from '../../utils/geocode';

/** `savedAddress` es el valor guardado; `address`, el texto completo con comuna que se busca. */
export type Locatable = { id: string; savedAddress: string | null; address: string; lat: number | null; lng: number | null };
export type LocationIssue = Exclude<GeocodeResult, { ok: true }>['reason'];

/** Coordenada que se guardaba cuando la direccion no se encontraba: equivale a no tener. */
export const hasReliableCoords = (lat: number | null, lng: number | null) =>
    lat !== null && lng !== null && !(Math.abs(Number(lat) + 33.4489) < 0.0001 && Math.abs(Number(lng) + 70.6693) < 0.0001);

/**
 * Ubica con Google los pedidos sin coordenada y la guarda, para que el mapa y el control de
 * distancia del repartidor sirvan. Devuelve los que no se pudieron ubicar.
 */
export const useQueueLocations = (items: Locatable[], mapsReady: boolean, onLocated: (id: string, lat: number, lng: number) => void) => {
    const [issues, setIssues] = useState<Record<string, LocationIssue>>({});
    const attempted = useRef(new Set<string>());
    const callback = useRef(onLocated);
    callback.current = onLocated;

    useEffect(() => {
        if (!mapsReady) return;
        let cancelled = false;
        (async () => {
            for (const item of items) {
                const key = `${item.id}|${item.address}`;
                if (hasReliableCoords(item.lat, item.lng) || attempted.current.has(key)) continue;
                const result = await geocodeAddress(item.address);
                if (cancelled) return;
                attempted.current.add(key);
                if (!result.ok) {
                    setIssues((prev) => ({ ...prev, [item.id]: result.reason }));
                    continue;
                }
                // Si alguien corrigio la direccion mientras Google respondia, esta coordenada ya no sirve.
                const { error } = await supabase.from('dispatch_queue_items').update({ client_lat_snapshot: result.lat, client_lng_snapshot: result.lng }).eq('id', item.id).eq('client_address_snapshot', item.savedAddress || '');
                if (cancelled) return;
                if (error) continue;
                setIssues(({ [item.id]: _resolved, ...rest }) => rest);
                callback.current(item.id, result.lat, result.lng);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [items, mapsReady]);

    return issues;
};
