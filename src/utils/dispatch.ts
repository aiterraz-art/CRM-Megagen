import { calculateDistance } from './geo';

/** Debe coincidir con dispatch_check_location en la base. */
export const OUT_OF_ZONE_METERS = 500;

export type RouteItemStatus = 'pending' | 'delivered' | 'closed' | 'failed' | 'rescheduled';
export type LocationStatus = 'on_site' | 'out_of_zone' | 'no_gps' | 'unverified' | 'office';
export type FailureReason = 'client_closed' | 'rejected' | 'wrong_address' | 'no_authorized_person' | 'other';

/** Fila que devuelven get_driver_route y get_dispatch_route. */
export type RouteStop = {
    id: string;
    route_id: string;
    order_id: string;
    queue_item_id: string | null;
    sequence_order: number;
    status: RouteItemStatus;
    notes: string | null;
    folio: number | null;
    invoice_number: string | null;
    client_name: string;
    client_address: string | null;
    client_comuna: string | null;
    client_office: string | null;
    client_phone: string | null;
    address_source: string | null;
    lat: number | null;
    lng: number | null;
    seller_name: string | null;
    attempt_count: number;
    delivered_at: string | null;
    recorded_at: string | null;
    proof_photo_url: string | null;
    received_by_name: string | null;
    received_by_rut: string | null;
    failure_reason: FailureReason | null;
    failure_detail: string | null;
    location_status: LocationStatus | null;
    location_note: string | null;
    distance_m: number | null;
    email_status: string | null;
    products: { name: string; sku: string | null; quantity: number }[];
};

export type DriverRoute = {
    id: string;
    name: string;
    status: 'draft' | 'in_progress' | 'completed';
    dispatch_date: string;
    created_at: string;
    items: RouteStop[];
};

export type GpsPoint = { lat: number; lng: number; accuracy: number | null };

export const FAILURE_REASONS: { value: FailureReason; label: string }[] = [
    { value: 'client_closed', label: 'Cliente cerrado' },
    { value: 'no_authorized_person', label: 'Nadie autorizado para recibir' },
    { value: 'rejected', label: 'Cliente rechaza el pedido' },
    { value: 'wrong_address', label: 'Dirección incorrecta' },
    { value: 'other', label: 'Otro motivo' },
];

export const failureReasonLabel = (reason: string | null | undefined) =>
    FAILURE_REASONS.find((item) => item.value === reason)?.label || 'No entregado';

const STOP_STATUS: Record<RouteItemStatus, { label: string; className: string }> = {
    pending: { label: 'Pendiente', className: 'bg-amber-50 text-amber-700 border-amber-100' },
    delivered: { label: 'Entregado', className: 'bg-emerald-50 text-emerald-700 border-emerald-100' },
    closed: { label: 'Cliente cerrado', className: 'bg-rose-50 text-rose-700 border-rose-100' },
    failed: { label: 'No entregado', className: 'bg-rose-50 text-rose-700 border-rose-100' },
    rescheduled: { label: 'Devuelto a la cola', className: 'bg-slate-50 text-slate-600 border-slate-200' },
};

export const stopStatus = (status: string | null | undefined) =>
    STOP_STATUS[(status || 'pending') as RouteItemStatus] || STOP_STATUS.pending;

export const isFailedStop = (status: string | null | undefined) => status === 'closed' || status === 'failed';

export const formatDistance = (meters: number | null | undefined) => {
    if (meters === null || meters === undefined) return '';
    return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toLocaleString('es-CL', { maximumFractionDigits: 1 })} km`;
};

export const locationStatusLabel = (status: string | null | undefined, distance?: number | null) => {
    switch (status) {
        case 'on_site': return 'En el lugar';
        case 'out_of_zone': return `Fuera de zona${distance ? ` · ${formatDistance(distance)}` : ''}`;
        case 'no_gps': return 'Sin GPS';
        case 'unverified': return 'Ubicación sin verificar';
        case 'office': return 'Registrado por oficina';
        default: return null;
    }
};

export const emailStatusLabel = (status: string | null | undefined) => {
    switch (status) {
        case 'pending':
        case 'sending': return 'Correo pendiente';
        case 'sent': return 'Correo enviado';
        case 'no_email': return 'Cliente sin correo';
        case 'failed': return 'Correo con error';
        default: return null;
    }
};

/** Decide si hay que pedir el motivo de ubicacion antes de confirmar la entrega. */
export const checkDeliveryLocation = (
    stop: Pick<RouteStop, 'lat' | 'lng'>,
    gps: GpsPoint | null
): { needsNote: boolean; distance: number | null } => {
    if (!gps) return { needsNote: true, distance: null };
    if (stop.lat === null || stop.lng === null) return { needsNote: false, distance: null };
    const distance = calculateDistance(gps.lat, gps.lng, Number(stop.lat), Number(stop.lng));
    return { needsNote: Math.round(distance) > OUT_OF_ZONE_METERS, distance };
};

export const fullAddress = (stop: Pick<RouteStop, 'client_address' | 'client_comuna'>) => {
    const address = (stop.client_address || '').trim();
    const comuna = (stop.client_comuna || '').trim();
    if (!address) return comuna;
    return comuna && !address.toLowerCase().includes(comuna.toLowerCase()) ? `${address}, ${comuna}` : address;
};

type Destination = { address: string; lat?: number | null; lng?: number | null };

export const googleMapsUrl = ({ address }: Destination) =>
    `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`;

export const wazeUrl = ({ address, lat, lng }: Destination) =>
    lat != null && lng != null
        ? `https://waze.com/ul?ll=${lat},${lng}&navigate=yes`
        : `https://waze.com/ul?q=${encodeURIComponent(address)}&navigate=yes`;

/** wa.me exige el numero completo sin signos; los celulares chilenos suelen venir sin el 56. */
export const whatsappUrl = (phone: string | null | undefined) => {
    let digits = String(phone || '').replace(/\D/g, '').replace(/^00/, '');
    if (digits.length === 8) digits = `569${digits}`;
    else if (digits.length === 9 && digits.startsWith('9')) digits = `56${digits}`;
    return digits.length >= 11 ? `https://wa.me/${digits}` : null;
};

/** Fecha de hoy en Chile, en formato AAAA-MM-DD. */
export const chileToday = (now = new Date()) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

/** Inicio y fin de un dia de Chile en UTC. El desfase cambia con el horario de verano. */
export const chileDayBounds = (day: string) => {
    const startOf = (value: string) => {
        const guess = new Date(`${value}T04:00:00Z`);
        const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Santiago', hour: '2-digit', hourCycle: 'h23' }).format(guess));
        // A las 04:00 UTC en Chile son las 00:00 (invierno) o la 01:00 (verano).
        return new Date(guess.getTime() - hour * 3_600_000).toISOString();
    };
    const next = new Date(`${day}T12:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    return { start: startOf(day), end: startOf(next.toISOString().slice(0, 10)) };
};

/** Las fechas sin hora se muestran tal cual: pasarlas por Date las corre un dia en Chile. */
export const formatDateOnly = (value: string | null | undefined) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || '');
    return match ? `${match[3]}/${match[2]}/${match[1]}` : '—';
};

export const formatDateTime = (value: string | null | undefined) => {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('es-CL', { dateStyle: 'short', timeStyle: 'short' });
};

export const isLateRoute = (route: { status: string; dispatch_date: string | null }, today = chileToday()) =>
    route.status !== 'completed' && Boolean(route.dispatch_date) && String(route.dispatch_date).slice(0, 10) < today;
