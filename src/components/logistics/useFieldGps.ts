import { useCallback, useEffect, useRef, useState } from 'react';
import { checkGPSConnection } from '../../utils/gps';
import type { GpsPoint } from '../../utils/dispatch';

export type FieldGpsStatus = 'searching' | 'ready' | 'error';

/**
 * Ubicacion del repartidor al abrir un registro. Busca primero una lectura precisa y, si no
 * la hay (interior de un edificio), acepta una aproximada antes de rendirse.
 */
export const useFieldGps = () => {
    const [point, setPoint] = useState<GpsPoint | null>(null);
    const [status, setStatus] = useState<FieldGpsStatus>('searching');
    const mounted = useRef(true);

    const locate = useCallback(async () => {
        setStatus('searching');
        for (const minAccuracyMeters of [100, 1000]) {
            try {
                const { coords } = await checkGPSConnection({ showAlert: false, timeoutMs: 10000, retries: 0, minAccuracyMeters });
                if (!mounted.current) return;
                setPoint({ lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy ?? null });
                setStatus('ready');
                return;
            } catch {
                if (!mounted.current) return;
            }
        }
        setPoint(null);
        setStatus('error');
    }, []);

    useEffect(() => {
        mounted.current = true;
        void locate();
        return () => {
            mounted.current = false;
        };
    }, [locate]);

    return { point, status, retry: locate };
};
