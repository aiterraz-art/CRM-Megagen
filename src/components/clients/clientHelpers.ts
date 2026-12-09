/**
 * Tipos, constantes y funciones de apoyo de la pantalla de Clientes.
 *
 * Viven aparte de pages/Clients.tsx para que el componente quede enfocado en estado y
 * pantalla, y para poder probarlas sin montar React (ver clientHelpers.test.ts).
 */
import { supabase } from '../../services/supabase';
import { Database } from '../../types/supabase';
import type { DuplicateReason } from '../../utils/clientDuplicates';

export type Client = Database['public']['Tables']['clients']['Row'];
export type ClientInsert = Database['public']['Tables']['clients']['Insert'] & { created_by?: string | null };
export type ClientUpdate = Database['public']['Tables']['clients']['Update'] & { created_by?: string | null };
export type ClientFollowupSettingsRow = Database['public']['Tables']['client_followup_settings']['Row'];
export type ReadonlyClientSearchResult = Database['public']['Functions']['search_clients_readonly']['Returns'][number];

export const CLIENTS_PAGE_SIZE = 25;

export type ClientSearchRow = {
    client: Client;
    last_activity_days: number;
    total_count: number;
    in_risk_count: number;
    with_coordinates_count: number;
    mine_count: number;
};

export const DEFAULT_CLIENT_FOLLOWUP_SETTINGS: ClientFollowupSettingsRow = {
    id: 'default',
    active_warning_days: 30,
    active_critical_days: 45,
    prospect_warning_days: 30,
    prospect_critical_days: 45,
    pool_reassignment_days: 30,
    quotation_loss_days: 3,
    updated_at: new Date().toISOString(),
    updated_by: null
};

// Google Maps Setup
export const GOOGLE_MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
export const SANTIAGO_CENTER = { lat: -33.4489, lng: -70.6693 };
export const ASSIGNABLE_ROLES = ['seller', 'jefe', 'manager', 'admin'];

export const normalizeRut = (rut: string): string => {
    // 1. Remove non-alphanumeric
    let clean = rut.replace(/[^0-9kK]/g, '');
    if (clean.length < 2) return clean;

    // 2. Identify body and dv
    const body = clean.slice(0, -1);
    const dv = clean.slice(-1).toUpperCase();

    // 3. Format with hyphen
    return `${body}-${dv}`;
};

export const normalizeSellerToken = (value: string): string => value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

export const formatDuplicateReasonLabel = (reason: DuplicateReason): string => {
    switch (reason) {
        case 'rut':
            return 'RUT';
        case 'name':
            return 'nombre';
        case 'phone_name':
            return 'nombre y teléfono';
        case 'name_address':
            return 'nombre y dirección';
        case 'name_contact':
            return 'nombre y contacto';
        case 'name_location':
            return 'nombre y ubicación';
        case 'name_geo':
            return 'nombre y GPS';
        default:
            return reason;
    }
};

export const getErrorMessage = (error: unknown): string => {
    if (!error) return 'desconocido';
    if (typeof error === 'string') return error;
    if (error instanceof Error) return error.message || 'desconocido';

    const candidate = error as {
        message?: string;
        details?: string;
        hint?: string;
        code?: string;
        error_description?: string;
    };

    const directMessage = candidate.message
        || candidate.details
        || candidate.hint
        || candidate.error_description
        || candidate.code;

    if (directMessage) return directMessage;

    try {
        const serialized = JSON.stringify(error, Object.getOwnPropertyNames(error as object));
        if (serialized && serialized !== '{}') return serialized;
    } catch {
        // noop
    }

    return 'desconocido';
};

export const normalizeSheetHeader = (value: string): string => value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export const buildNormalizedSheetRow = (row: Record<string, unknown>) => {
    const normalizedRow: Record<string, unknown> = {};
    Object.entries(row).forEach(([key, value]) => {
        normalizedRow[normalizeSheetHeader(key)] = value;
    });
    return normalizedRow;
};

export const getSheetValue = (row: Record<string, unknown>, headers: string[]) => {
    for (const header of headers) {
        const normalizedHeader = normalizeSheetHeader(header);
        if (Object.prototype.hasOwnProperty.call(row, normalizedHeader)) {
            return row[normalizedHeader];
        }
    }

    return undefined;
};

export const hasSheetColumn = (row: Record<string, unknown>, headers: string[]) => {
    return headers.some((header) => Object.prototype.hasOwnProperty.call(row, normalizeSheetHeader(header)));
};

export const isBlankSpreadsheetValue = (value: unknown): boolean => value == null || `${value}`.trim() === '';

export const looksLikeRutValue = (value: string): boolean => {
    const clean = (value || '').replace(/[^0-9kK]/g, '').toUpperCase();
    if (clean.length < 2) return false;
    const body = clean.slice(0, -1);
    const dv = clean.slice(-1);
    return /^[0-9]+$/.test(body) && /^[0-9K]$/.test(dv);
};

export const isMissingRutRpcError = (error: any) => {
    const msg = `${error?.message || ''}`.toLowerCase();
    const code = `${error?.code || ''}`.toUpperCase();
    return code === 'PGRST202' || msg.includes('check_rut_exists') || msg.includes('schema cache');
};

export const isRutUniqueViolation = (error: any) => {
    const msg = `${error?.message || ''}`.toLowerCase();
    const code = `${error?.code || ''}`.toUpperCase();
    return code === '23505' || msg.includes('clients_rut_key') || msg.includes('duplicate key value');
};

export const fallbackRutLookup = async (normalizedRut: string, profileId?: string | null) => {
    if (!normalizedRut) return { exists: false, owner_name: null as string | null };

    // Fallback scope when RPC is missing: avoids blocking creation with hard error.
    let query = supabase
        .from('clients')
        .select('id, name, created_by')
        .eq('rut', normalizedRut)
        .limit(1);

    if (profileId) {
        query = query.or(`created_by.eq.${profileId},created_by.is.null`);
    }

    const { data, error } = await query.maybeSingle();
    if (error) throw error;

    return {
        exists: Boolean(data?.id),
        owner_name: data?.name || null
    };
};

/**
 * Lee la tabla de clientes completa, por tramos.
 *
 * Hoy los servidores no fijan `max-rows` en PostgREST, asi que una sola consulta traeria
 * todo. Se pide por tramos para que las importaciones sigan viendo la cartera completa si
 * algun dia se configura ese limite (Supabase lo trae en 1000 por defecto en otros entornos).
 */
export const fetchAllClientRows = async <T,>(columns: string): Promise<T[]> => {
    const PAGE_SIZE = 1000;
    const rows: T[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase
            .from('clients')
            .select(columns)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true })
            .range(from, from + PAGE_SIZE - 1);
        if (error) throw error;
        if (!data || data.length === 0) break;
        rows.push(...(data as unknown as T[]));
    }
    return rows;
};

export const rutLookupKey = (rut: string | null | undefined) => normalizeRut(rut || '').toUpperCase();

/**
 * Indice en memoria de la cartera para las importaciones: busca por id y por RUT en
 * tiempo constante, en lugar de recorrer la cartera completa en cada fila del Excel.
 */
export const buildClientIndex = <T extends { id: string; rut: string | null }>(initial: T[]) => {
    const byId = new globalThis.Map<string, T>();
    const byRut = new globalThis.Map<string, T>();
    const put = (client: T) => {
        const previous = byId.get(client.id);
        if (previous?.rut) {
            const previousKey = rutLookupKey(previous.rut);
            if (byRut.get(previousKey)?.id === client.id) byRut.delete(previousKey);
        }
        byId.set(client.id, client);
        const key = rutLookupKey(client.rut);
        // Ante RUT repetidos se conserva el cliente mas antiguo, igual que hacia find().
        if (key && !byRut.has(key)) byRut.set(key, client);
    };
    initial.forEach(put);
    return {
        put,
        getById: (id: string) => byId.get(id) || null,
        getByRut: (rut: string | null | undefined) => {
            const key = rutLookupKey(rut);
            return key ? byRut.get(key) || null : null;
        },
        values: () => Array.from(byId.values())
    };
};

export const getDistanceFromLatLonInKm =(lat1: number, lon1: number, lat2: number, lon2: number) => {
    const R = 6371; // Radius of the earth in km
    const dLat = deg2rad(lat2 - lat1);
    const dLon = deg2rad(lon2 - lon1);
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(deg2rad(lat1)) * Math.cos(deg2rad(lat2)) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    const d = R * c; // Distance in km
    return d;
};

export const deg2rad = (deg: number) => {
    return deg * (Math.PI / 180);
};

export const hasClientCoordinates = (client: { lat: number | null; lng: number | null }) => {
    const lat = Number(client.lat);
    const lng = Number(client.lng);
    return client.lat != null && client.lng != null
        && Number.isFinite(lat) && Number.isFinite(lng)
        && !(lat === 0 && lng === 0);
};

export const buildClientFormState = (assignedSellerId = '') => ({
    name: '',
    rut: '',
    phone: '',
    email: '',
    address: '',
    // True only when the address came from a Google Maps suggestion (or is an
    // existing client's saved address left untouched), so every address is normalized.
    addressVerified: false,
    lat: SANTIAGO_CENTER.lat,
    lng: SANTIAGO_CENTER.lng,
    notes: '',
    giro: '',
    comuna: '',
    office: '',
    doctorSpecialty: '',
    scannerType: '',
    printerType: '',
    implantSystems: '',
    laboratoryPartner: '',
    assignedSellerId,
    creditDays: 0,
    requiresDiscountApproval: true
});
