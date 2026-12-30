export type GeocodeResult =
    | { ok: true; lat: number; lng: number }
    | { ok: false; reason: 'not_found' | 'imprecise' | 'unavailable' };

/**
 * Ubica una direccion con Google. Requiere que la API de Maps ya este cargada.
 *
 * Descarta los resultados aproximados (el centro de una comuna o ciudad): guardarlos fue lo
 * que dejo cientos de despachos en el centro de Santiago.
 */
export const geocodeAddress = async (address: string): Promise<GeocodeResult> => {
    const normalized = address.trim();
    if (!normalized) return { ok: false, reason: 'not_found' };
    if (typeof window === 'undefined' || !window.google?.maps?.Geocoder) return { ok: false, reason: 'unavailable' };

    const cacheKey = `delivery_geocode:v3:${normalized.toLowerCase()}`;
    try {
        const cached = window.sessionStorage.getItem(cacheKey);
        if (cached) return JSON.parse(cached) as GeocodeResult;
    } catch {
        // Sin cache se consulta de nuevo.
    }

    try {
        const { results } = await new window.google.maps.Geocoder().geocode({
            address: /chile/i.test(normalized) ? normalized : `${normalized}, Chile`,
            componentRestrictions: { country: 'CL' },
        });
        const match = results?.[0];
        let result: GeocodeResult;
        if (!match) result = { ok: false, reason: 'not_found' };
        else if (String(match.geometry.location_type) === 'APPROXIMATE') result = { ok: false, reason: 'imprecise' };
        else result = { ok: true, lat: match.geometry.location.lat(), lng: match.geometry.location.lng() };
        try {
            window.sessionStorage.setItem(cacheKey, JSON.stringify(result));
        } catch {
            // El cache es opcional.
        }
        return result;
    } catch (error: any) {
        if (String(error?.code || error?.message || '').includes('ZERO_RESULTS')) return { ok: false, reason: 'not_found' };
        return { ok: false, reason: 'unavailable' };
    }
};
