import { useEffect, useMemo, useState } from 'react';
import { AdvancedMarker, Map as GoogleMap, Pin, useMap, useMapsLibrary } from '@vis.gl/react-google-maps';

export type MapStop = { id: string; lat: number; lng: number; label: string; tone?: 'pending' | 'done' | 'failed' };
type Point = { lat: number; lng: number };

const SANTIAGO = { lat: -33.4489, lng: -70.6693 };
const TONES = { pending: '#4F46E5', done: '#059669', failed: '#E11D48' };
/** Limite de paradas intermedias de Google por consulta. */
export const MAX_WAYPOINTS = 25;

/** Dibuja el recorrido en el orden dado y encuadra las paradas. */
const RouteLine = ({ stops, origin }: { stops: MapStop[]; origin: Point | null }) => {
    const map = useMap();
    const routes = useMapsLibrary('routes');
    // La consulta a Google se paga: solo se repite si cambian las paradas o su orden.
    const key = JSON.stringify([origin && [origin.lat, origin.lng], stops.map((stop) => [stop.lat, stop.lng])]);

    useEffect(() => {
        if (!map || stops.length === 0) return;
        const points: Point[] = origin ? [origin, ...stops] : stops;
        if (points.length === 1) {
            map.setCenter(points[0]);
            map.setZoom(15);
            return;
        }
        const bounds = new google.maps.LatLngBounds();
        points.forEach((point) => bounds.extend({ lat: point.lat, lng: point.lng }));
        map.fitBounds(bounds, 48);
        if (!routes) return;

        let cancelled = false;
        const renderer = new routes.DirectionsRenderer({
            map,
            suppressMarkers: true,
            preserveViewport: true,
            polylineOptions: { strokeColor: '#4F46E5', strokeWeight: 5, strokeOpacity: 0.8 },
        });
        const path = points.slice(0, MAX_WAYPOINTS + 2);
        new routes.DirectionsService().route({
            origin: path[0],
            destination: path[path.length - 1],
            waypoints: path.slice(1, -1).map((location) => ({ location: { lat: location.lat, lng: location.lng }, stopover: true })),
            travelMode: google.maps.TravelMode.DRIVING,
            optimizeWaypoints: false,
        }).then((response) => {
            if (!cancelled) renderer.setDirections(response);
        }).catch((error) => console.warn('No se pudo dibujar el recorrido:', error));

        return () => {
            cancelled = true;
            renderer.setMap(null);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [map, routes, key]);

    return null;
};

type RouteMapProps = {
    stops: MapStop[];
    origin?: Point | null;
    userLocation?: Point | null;
    onSelect?: (id: string) => void;
    className?: string;
};

/** Debe ir dentro de un APIProvider. */
const RouteMap = ({ stops, origin = null, userLocation = null, onSelect, className = 'h-[60dvh]' }: RouteMapProps) => {
    // El recorrido parte de la primera ubicacion conocida: seguir al repartidor lo recalcularia
    // con cada movimiento.
    const [firstLocation, setFirstLocation] = useState<Point | null>(userLocation);
    useEffect(() => {
        setFirstLocation((current) => current || userLocation);
    }, [userLocation]);
    const pending = useMemo(() => stops.filter((stop) => (stop.tone || 'pending') === 'pending'), [stops]);

    return (
        <div className={`overflow-hidden rounded-[2rem] border border-gray-100 shadow-sm ${className}`}>
            <GoogleMap defaultCenter={stops[0] || SANTIAGO} defaultZoom={12} mapId="DRIVER_MAP" className="h-full w-full" gestureHandling="greedy" streetViewControl={false} mapTypeControl={false}>
                <RouteLine stops={pending} origin={origin || firstLocation} />
                {userLocation && (
                    <AdvancedMarker position={userLocation} title="Tu ubicación" zIndex={0}>
                        <div className="h-4 w-4 rounded-full border-2 border-white bg-sky-500 shadow" />
                    </AdvancedMarker>
                )}
                {stops.map((stop) => (
                    <AdvancedMarker key={stop.id} position={{ lat: stop.lat, lng: stop.lng }} onClick={onSelect ? () => onSelect(stop.id) : undefined}>
                        <Pin background={TONES[stop.tone || 'pending']} borderColor="white" glyph={stop.label} glyphColor="white" scale={1.2} />
                    </AdvancedMarker>
                ))}
            </GoogleMap>
        </div>
    );
};

export default RouteMap;
