import { useState, useEffect, useMemo, useRef } from 'react';
import { supabase } from '../services/supabase';
import { useNavigate } from 'react-router-dom';
import { Search, Plus, MapPin, ChevronRight, Phone, Mail, Trash2, Building2, Pencil, Send, Paperclip, X, FileText, Upload, AlertCircle, Users, UserCircle2, RefreshCw, CheckCircle2, Download, LockKeyhole } from 'lucide-react';
import * as XLSX from 'xlsx';
import { Database } from '../types/supabase';
import { Link } from 'react-router-dom';
import { useUser } from '../contexts/UserContext';
import { ID_FILTER_CHUNK_SIZE, chunkArray } from '../utils/chunk';
import { APIProvider, Map, AdvancedMarker, Pin, useMapsLibrary, useMap } from '@vis.gl/react-google-maps';
import ClientDetailModal from '../components/modals/ClientDetailModal';
import CallOutcomeModal from '../components/modals/CallOutcomeModal';
import { checkGPSConnection } from '../utils/gps';
import { sendGmailMessage } from '../utils/gmail';
import { isProspectStatus } from '../utils/prospect';
import { is3DentalCompany } from '../utils/companyConfig';
import {
    computeDuplicateClientGroups,
    DuplicateReason,
    findDuplicateClientInList,
    findPotentialDuplicateClient,
    mergeClientDuplicates,
    saveClientWithDeduplication
} from '../utils/clientDuplicates';

import { notify, confirmAction, showMessage } from '../utils/feedback';
type Client = Database['public']['Tables']['clients']['Row'];
type ClientInsert = Database['public']['Tables']['clients']['Insert'] & { created_by?: string | null };
type ClientUpdate = Database['public']['Tables']['clients']['Update'] & { created_by?: string | null };
type ClientFollowupSettingsRow = Database['public']['Tables']['client_followup_settings']['Row'];
type ReadonlyClientSearchResult = Database['public']['Functions']['search_clients_readonly']['Returns'][number];

const CLIENTS_PAGE_SIZE = 25;

type ClientSearchRow = {
    client: Client;
    last_activity_days: number;
    total_count: number;
    in_risk_count: number;
    with_coordinates_count: number;
    mine_count: number;
};

const DEFAULT_CLIENT_FOLLOWUP_SETTINGS: ClientFollowupSettingsRow = {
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
const GOOGLE_MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
const SANTIAGO_CENTER = { lat: -33.4489, lng: -70.6693 };
const ASSIGNABLE_ROLES = ['seller', 'jefe', 'manager', 'admin'];

// Helper to auto-pan map when location changes
const MapHandler = ({ place }: { place: { lat: number; lng: number } | null }) => {
    const map = useMap();
    useEffect(() => {
        if (!map || !place) return;
        if (place.lat !== 0 && place.lng !== 0) {
            map.panTo(place);
            map.setZoom(15);
        }
    }, [map, place]);
    return null;
};

const normalizeRut = (rut: string): string => {
    // 1. Remove non-alphanumeric
    let clean = rut.replace(/[^0-9kK]/g, '');
    if (clean.length < 2) return clean;

    // 2. Identify body and dv
    const body = clean.slice(0, -1);
    const dv = clean.slice(-1).toUpperCase();

    // 3. Format with hyphen
    return `${body}-${dv}`;
};

const normalizeSellerToken = (value: string): string => value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const formatDuplicateReasonLabel = (reason: DuplicateReason): string => {
    switch (reason) {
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

const getErrorMessage = (error: unknown): string => {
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

const normalizeSheetHeader = (value: string): string => value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const buildNormalizedSheetRow = (row: Record<string, unknown>) => {
    const normalizedRow: Record<string, unknown> = {};
    Object.entries(row).forEach(([key, value]) => {
        normalizedRow[normalizeSheetHeader(key)] = value;
    });
    return normalizedRow;
};

const getSheetValue = (row: Record<string, unknown>, headers: string[]) => {
    for (const header of headers) {
        const normalizedHeader = normalizeSheetHeader(header);
        if (Object.prototype.hasOwnProperty.call(row, normalizedHeader)) {
            return row[normalizedHeader];
        }
    }

    return undefined;
};

const hasSheetColumn = (row: Record<string, unknown>, headers: string[]) => {
    return headers.some((header) => Object.prototype.hasOwnProperty.call(row, normalizeSheetHeader(header)));
};

const isBlankSpreadsheetValue = (value: unknown): boolean => value == null || `${value}`.trim() === '';

const looksLikeRutValue = (value: string): boolean => {
    const clean = (value || '').replace(/[^0-9kK]/g, '').toUpperCase();
    if (clean.length < 2) return false;
    const body = clean.slice(0, -1);
    const dv = clean.slice(-1);
    return /^[0-9]+$/.test(body) && /^[0-9K]$/.test(dv);
};

const isMissingRutRpcError = (error: any) => {
    const msg = `${error?.message || ''}`.toLowerCase();
    const code = `${error?.code || ''}`.toUpperCase();
    return code === 'PGRST202' || msg.includes('check_rut_exists') || msg.includes('schema cache');
};

const isRutUniqueViolation = (error: any) => {
    const msg = `${error?.message || ''}`.toLowerCase();
    const code = `${error?.code || ''}`.toUpperCase();
    return code === '23505' || msg.includes('clients_rut_key') || msg.includes('duplicate key value');
};

const fallbackRutLookup = async (normalizedRut: string, profileId?: string | null) => {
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
const fetchAllClientRows = async <T,>(columns: string): Promise<T[]> => {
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

const rutLookupKey = (rut: string | null | undefined) => normalizeRut(rut || '').toUpperCase();

/**
 * Indice en memoria de la cartera para las importaciones: busca por id y por RUT en
 * tiempo constante, en lugar de recorrer la cartera completa en cada fila del Excel.
 */
const buildClientIndex = <T extends { id: string; rut: string | null }>(initial: T[]) => {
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

const getDistanceFromLatLonInKm =(lat1: number, lon1: number, lat2: number, lon2: number) => {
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

const deg2rad = (deg: number) => {
    return deg * (Math.PI / 180);
};

const hasClientCoordinates = (client: { lat: number | null; lng: number | null }) => {
    const lat = Number(client.lat);
    const lng = Number(client.lng);
    return client.lat != null && client.lng != null
        && Number.isFinite(lat) && Number.isFinite(lng)
        && !(lat === 0 && lng === 0);
};

const buildClientFormState = (assignedSellerId = '') => ({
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

const ClientsContent = () => {
    const { profile, hasPermission } = useUser();
    const navigate = useNavigate();
    const searchParams = new URLSearchParams(window.location.search);
    const initialFilter = searchParams.get('filter') || 'all';

    // La cartera ya no se carga entera: se pide una pagina a la base, con la busqueda y
    // los filtros resueltos alli. Asi el coste de abrir el modulo no crece con la cartera.
    const [clients, setClients] = useState<Client[]>([]);
    const [currentPage, setCurrentPage] = useState(1);
    const [clientTotals, setClientTotals] = useState({ total: 0, inRisk: 0, withCoordinates: 0, mine: 0 });
    // Clientes que comparten nombre normalizado con algun otro. Son los unicos candidatos
    // posibles a duplicado, de modo que basta con ellos para reproducir el agrupamiento.
    const [duplicateCandidates, setDuplicateCandidates] = useState<Client[]>([]);
    const [readonlySearchClients, setReadonlySearchClients] = useState<ReadonlyClientSearchResult[]>([]);
    const [readonlySearchLoading, setReadonlySearchLoading] = useState(false);
    const [readonlySearchError, setReadonlySearchError] = useState<string | null>(null);
    const [neglectFilter, setNeglectFilter] = useState<'all' | 'neglected'>(initialFilter as any);
    const [search, setSearch] = useState('');
    // La busqueda ahora viaja a la base, asi que se espera a que el usuario deje de
    // escribir en lugar de consultar en cada pulsacion.
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [loading, setLoading] = useState(true);
    const [profiles, setProfiles] = useState<any[]>([]);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [lastRefreshAt, setLastRefreshAt] = useState<string | null>(null);

    // Client 360 View State
    const [selectedClient, setSelectedClient] = useState<Client | null>(null);
    const [neglectedData, setNeglectedData] = useState<Record<string, number>>({});
    const [clientFollowupSettings, setClientFollowupSettings] = useState<ClientFollowupSettingsRow>(DEFAULT_CLIENT_FOLLOWUP_SETTINGS);

    // Client Modal State
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [isEditing, setIsEditing] = useState<string | null>(null);
    const [editScope, setEditScope] = useState<'full' | 'credit'>('full');
    const [submitting, setSubmitting] = useState(false);

    // Email Modal State
    const [isEmailModalOpen, setIsEmailModalOpen] = useState(false);
    const [sendingEmail, setSendingEmail] = useState(false);
    const [emailData, setEmailData] = useState({
        to: '',
        cc: '',
        subject: '',
        message: '',
        clientName: '',
        clientId: ''
    });
    const [attachment, setAttachment] = useState<File | null>(null);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const csvInputRef = useRef<HTMLInputElement>(null);
    const updateInputRef = useRef<HTMLInputElement>(null);
    const creditDaysInputRef = useRef<HTMLInputElement>(null);
    const [importing, setImporting] = useState(false);
    const [updatingClients, setUpdatingClients] = useState(false);
    const [creditDaysImporting, setCreditDaysImporting] = useState(false);
    const [mergingDuplicateGroupId, setMergingDuplicateGroupId] = useState<string | null>(null);
    const [exporting, setExporting] = useState(false);
    const [callOutcomeClient, setCallOutcomeClient] = useState<{ id: string; name: string } | null>(null);

    const [viewMode, setViewMode] = useState<'all' | 'mine'>('all'); // For Admins
    const [portfolioTab, setPortfolioTab] = useState<'portfolio' | 'pool' | 'archived'>('portfolio');
    const [clientTypeFilter, setClientTypeFilter] = useState<'all' | 'active' | 'prospect'>('all');
    const [sellerFilter, setSellerFilter] = useState<string>('all');
    const [poolAssigneeId, setPoolAssigneeId] = useState<string>('');
    const canReassignPoolLead = hasPermission('ASSIGN_CLIENTS');
    const canAssignClientOwner = hasPermission('ASSIGN_CLIENTS');
    const canManageClientCredit = hasPermission('MANAGE_CLIENT_CREDIT');
    const canMergeDuplicateGroups = hasPermission('MERGE_CLIENTS');
    const canEditAnyClient = hasPermission('MANAGE_CLIENTS');
    const canManageDiscountPolicy = hasPermission('MANAGE_DISCOUNT_POLICY');
    const show3DentalClientFields = is3DentalCompany();
    const canViewAll = hasPermission('VIEW_ALL_CLIENTS');

    // New/Edit Client Form State
    const [clientForm, setClientForm] = useState(buildClientFormState());

    // Maps State for Modal
    const [manualLocation, setManualLocation] = useState<{ lat: number; lng: number } | null>(null);

    // Places Autocomplete Setup
    const placesLib = useMapsLibrary('places');
    const inputRef = useRef<HTMLInputElement>(null);
    const autocompleteRef = useRef<google.maps.places.Autocomplete | null>(null);

    // PERSISTENCE LOGIC: Save state to LocalStorage to prevent data loss on mobile app switch
    useEffect(() => {
        const savedState = localStorage.getItem('crm_client_draft');
        if (savedState) {
            try {
                const parsed = JSON.parse(savedState);
                // Only restore if it was open
                if (parsed.isModalOpen) {
                    setClientForm({ ...buildClientFormState(), ...(parsed.clientForm || {}) });
                    setManualLocation(parsed.manualLocation);
                    setIsEditing(parsed.isEditing);
                    // Sin esto, quien solo puede editar el credito volvia al formulario
                    // completo tras cambiar de app en el telefono.
                    setEditScope(parsed.editScope === 'credit' ? 'credit' : 'full');
                    setIsModalOpen(true);
                }
            } catch (e) {
                console.error("Error restoring client draft:", e);
                localStorage.removeItem('crm_client_draft');
            }
        }
    }, []);

    // Save state whenever it changes
    useEffect(() => {
        if (isModalOpen) {
            const stateToSave = {
                clientForm,
                manualLocation,
                isEditing,
                editScope,
                isModalOpen: true
            };
            localStorage.setItem('crm_client_draft', JSON.stringify(stateToSave));
        } else {
            // If closed explicitly, clear the draft to avoid phantom openings later
            localStorage.removeItem('crm_client_draft');
        }
    }, [clientForm, manualLocation, isEditing, editScope, isModalOpen]);

    useEffect(() => {
        if (!placesLib || !inputRef.current || !isModalOpen) return;

        const autocomplete = new placesLib.Autocomplete(inputRef.current, {
            componentRestrictions: { country: 'cl' },
            fields: ['formatted_address', 'geometry', 'address_components'],
            types: ['address']
        });

        autocompleteRef.current = autocomplete;

        const listener = autocomplete.addListener('place_changed', () => {
            const place = autocomplete.getPlace();
            if (!place) return;

            const formattedAddress = place.formatted_address || inputRef.current?.value || '';
            const lat = place.geometry?.location?.lat();
            const lng = place.geometry?.location?.lng();

            let comuna = '';
            const components = place.address_components;
            if (components) {
                const comunaComponent = components.find((c: any) => c.types.includes('administrative_area_level_3'))
                    || components.find((c: any) => c.types.includes('locality'));
                comuna = comunaComponent?.long_name || comunaComponent?.short_name || '';
            }

            if (!comuna && formattedAddress) {
                const parts = formattedAddress.split(',');
                if (parts.length >= 2) {
                    comuna = parts[parts.length - 2].replace(/\d+/g, '').trim();
                }
            }

            const isNormalizedPlace = Boolean(place.formatted_address) && typeof lat === 'number' && typeof lng === 'number';

            setClientForm((prev) => ({
                ...prev,
                address: formattedAddress || prev.address,
                addressVerified: isNormalizedPlace,
                lat: typeof lat === 'number' ? lat : prev.lat,
                lng: typeof lng === 'number' ? lng : prev.lng,
                comuna: comuna || prev.comuna
            }));

            if (typeof lat === 'number' && typeof lng === 'number') {
                setManualLocation({ lat, lng });
            }
        });

        return () => {
            listener.remove();
            google.maps.event.clearInstanceListeners(autocomplete);
            autocompleteRef.current = null;
        };
    }, [placesLib, isModalOpen]);

    // Initial Fetch
    const fetchClientFollowupSettings = async () => {
        try {
            const { data, error } = await supabase
                .from('client_followup_settings')
                .select('*')
                .eq('id', 'default')
                .maybeSingle();

            if (error) {
                console.error('Error fetching client followup settings:', error);
                setClientFollowupSettings(DEFAULT_CLIENT_FOLLOWUP_SETTINGS);
                return DEFAULT_CLIENT_FOLLOWUP_SETTINGS;
            }

            const nextSettings = data || DEFAULT_CLIENT_FOLLOWUP_SETTINGS;
            setClientFollowupSettings(nextSettings);
            return nextSettings;
        } catch (error) {
            console.error('Error fetching client followup settings:', error);
            setClientFollowupSettings(DEFAULT_CLIENT_FOLLOWUP_SETTINGS);
            return DEFAULT_CLIENT_FOLLOWUP_SETTINGS;
        }
    };

    const buildClientSearchParams = (page: number, pageSize: number) => ({
        p_actor_id: profile?.id ?? null,
        // Sin VIEW_ALL_CLIENTS el usuario queda acotado a su propia cartera.
        p_can_view_all: canViewAll,
        p_portfolio_tab: portfolioTab,
        p_view_mode: viewMode,
        p_search: debouncedSearch,
        p_client_type: clientTypeFilter,
        p_neglect: neglectFilter,
        p_seller: sellerFilter,
        p_limit: pageSize,
        p_offset: Math.max(0, (page - 1) * pageSize)
    });

    // Cada consulta lleva un numero de orden. Si el usuario cambia de filtro o de pagina
    // antes de que llegue la respuesta anterior, esa respuesta ya no corresponde a lo que
    // se ve en pantalla y se descarta en vez de pisar los resultados nuevos.
    const clientsRequestSeqRef = useRef(0);

    const fetchClients = async () => {
        const requestSeq = ++clientsRequestSeqRef.current;
        const isStale = () => requestSeq !== clientsRequestSeqRef.current;
        setLoading(true);
        setErrorMessage(null);
        try {
            const { data, error } = await supabase.rpc(
                'search_clients_paged',
                buildClientSearchParams(currentPage, CLIENTS_PAGE_SIZE)
            );

            if (isStale()) return;
            if (error) throw error;

            const rows = (data || []) as ClientSearchRow[];
            const pageClients = rows.map((row) => row.client);
            const neglectMap: Record<string, number> = {};
            rows.forEach((row) => {
                if (row.client?.id) neglectMap[row.client.id] = row.last_activity_days;
            });

            setClients(pageClients);
            setNeglectedData(neglectMap);
            // Los totales llegan calculados sobre el conjunto filtrado completo, no sobre
            // la pagina, para que los indicadores sigan significando lo mismo.
            setClientTotals({
                total: Number(rows[0]?.total_count || 0),
                inRisk: Number(rows[0]?.in_risk_count || 0),
                withCoordinates: Number(rows[0]?.with_coordinates_count || 0),
                mine: Number(rows[0]?.mine_count || 0)
            });
            setLastRefreshAt(new Date().toISOString());
        } catch (err: any) {
            if (isStale()) return;
            console.error("Critical error in fetchClients:", err);
            setErrorMessage(err?.message || 'No se pudo cargar la cartera de clientes.');
        } finally {
            if (!isStale()) setLoading(false);
        }
    };

    /**
     * Trae el conjunto filtrado completo, no solo la pagina.
     *
     * Lo usan las exportaciones, que deben seguir cubriendo todo lo filtrado. La funcion
     * limita cada llamada a 200 filas, asi que se recorre por paginas hasta completar.
     */
    const fetchAllMatchingClients = async (): Promise<{ clients: Client[]; daysById: Record<string, number> }> => {
        const BATCH_SIZE = 200;
        const todos: Client[] = [];
        const daysById: Record<string, number> = {};
        let page = 1;
        let total = Infinity;

        while (todos.length < total) {
            const { data, error } = await supabase.rpc(
                'search_clients_paged',
                buildClientSearchParams(page, BATCH_SIZE)
            );

            if (error) throw error;

            const rows = (data || []) as ClientSearchRow[];
            if (rows.length === 0) break;

            total = Number(rows[0]?.total_count || 0);
            rows.forEach((row) => {
                if (!row.client?.id) return;
                todos.push(row.client);
                daysById[row.client.id] = row.last_activity_days;
            });
            page += 1;
        }

        return { clients: todos, daysById };
    };

    /**
     * Carga los clientes que comparten nombre normalizado con algun otro.
     *
     * La deteccion de duplicados necesita ver la cartera entera, pero solo puede agrupar
     * clientes con el mismo nombre normalizado, de modo que basta con traer esos. Hoy no
     * hay ninguno en produccion, asi que en la practica no cuesta nada.
     */
    const fetchDuplicateCandidates = async () => {
        try {
            const { data: grupos, error: gruposError } = await supabase
                .from('vw_client_duplicate_names')
                .select('client_ids');

            if (gruposError) throw gruposError;

            const ids = (grupos || []).flatMap((grupo: any) => (grupo?.client_ids || []) as string[]);
            if (ids.length === 0) {
                setDuplicateCandidates([]);
                return;
            }

            const bloques = await Promise.all(
                chunkArray(ids, ID_FILTER_CHUNK_SIZE).map((bloque) =>
                    supabase.from('clients').select('*').in('id', bloque)
                )
            );

            const candidatos: Client[] = [];
            for (const { data, error } of bloques) {
                if (error) throw error;
                if (data) candidatos.push(...(data as Client[]));
            }

            setDuplicateCandidates(candidatos);
        } catch (err: any) {
            console.error('No se pudieron cargar los candidatos a duplicado:', err);
            setDuplicateCandidates([]);
        }
    };

    const fetchProfiles = async () => {
        const { data } = await supabase.from('profiles').select('id, email, full_name, role');
        if (data) {
            setProfiles(data);
            const firstAssignable = data.find((p) => ASSIGNABLE_ROLES.includes((p.role || '').toLowerCase()));
            if (firstAssignable && !poolAssigneeId) {
                setPoolAssigneeId(firstAssignable.id);
            }
        }
    };

    useEffect(() => {
        const temporizador = window.setTimeout(() => setDebouncedSearch(search.trim()), 350);
        return () => window.clearTimeout(temporizador);
    }, [search]);

    // Cualquier cambio de filtro devuelve a la primera pagina: mantener la pagina actual
    // dejaria al usuario en un tramo que quiza ya no existe en el nuevo conjunto.
    // Se resuelve en el mismo efecto que consulta para no pedir primero la pagina vieja
    // con el filtro nuevo y luego la pagina 1 (dos consultas por cada cambio de filtro).
    const filtersKey = JSON.stringify([debouncedSearch, portfolioTab, viewMode, clientTypeFilter, neglectFilter, sellerFilter]);
    const lastFiltersKeyRef = useRef(filtersKey);

    useEffect(() => {
        if (!profile?.id) return;
        if (lastFiltersKeyRef.current !== filtersKey) {
            lastFiltersKeyRef.current = filtersKey;
            if (currentPage !== 1) {
                setCurrentPage(1);
                return;
            }
        }
        void fetchClients();
    }, [profile?.id, filtersKey, currentPage]);

    useEffect(() => {
        if (!profile?.id) return;
        // Los umbrales de seguimiento casi nunca cambian: basta con leerlos al abrir el
        // modulo, no en cada pagina o filtro.
        void fetchClientFollowupSettings();
        void fetchProfiles();
        void fetchDuplicateCandidates();
    }, [profile?.id]);

    // Sellers keep their normal portfolio scope. This separate, limited lookup only
    // returns other sellers' matches as read-only references while a search is active.
    useEffect(() => {
        const term = search.trim();
        if (canViewAll || term.length < 2) {
            setReadonlySearchClients([]);
            setReadonlySearchLoading(false);
            setReadonlySearchError(null);
            return;
        }

        let cancelled = false;
        setReadonlySearchClients([]);
        setReadonlySearchLoading(true);
        setReadonlySearchError(null);
        const timeoutId = window.setTimeout(async () => {
            const { data, error } = await supabase.rpc('search_clients_readonly', { p_search: term });
            if (cancelled) return;

            if (error) {
                console.error('Error searching read-only clients:', error);
                setReadonlySearchClients([]);
                setReadonlySearchError('No se pudieron consultar las coincidencias en otras carteras.');
            } else {
                setReadonlySearchClients(data || []);
            }
            setReadonlySearchLoading(false);
        }, 350);

        return () => {
            cancelled = true;
            window.clearTimeout(timeoutId);
        };
    }, [search, canViewAll]);

    const handleOpenModal = (clientToEdit?: Client, mode: 'full' | 'credit' = 'full') => {
        if (clientToEdit) {
            setIsEditing(clientToEdit.id);
            setEditScope(mode);
            setClientForm({
                ...buildClientFormState(clientToEdit.created_by || ''),
                name: clientToEdit.name,
                rut: clientToEdit.rut || '',
                phone: clientToEdit.phone || '',
                email: clientToEdit.email || '',
                address: clientToEdit.address || '',
                addressVerified: Boolean(clientToEdit.address),
                lat: clientToEdit.lat ?? SANTIAGO_CENTER.lat,
                lng: clientToEdit.lng ?? SANTIAGO_CENTER.lng,
                notes: clientToEdit.notes || '',
                giro: clientToEdit.giro || '',
                doctorSpecialty: clientToEdit.doctor_specialty || '',
                scannerType: clientToEdit.scanner_type || '',
                printerType: clientToEdit.printer_type || '',
                implantSystems: clientToEdit.implant_systems || '',
                laboratoryPartner: clientToEdit.laboratory_partner || '',
                comuna: clientToEdit.comuna || '',
                office: clientToEdit.office || '',
                assignedSellerId: clientToEdit.created_by || '',
                creditDays: clientToEdit.credit_days ?? 0,
                requiresDiscountApproval: Boolean(clientToEdit.requires_discount_approval)
            });
            if (clientToEdit.lat && clientToEdit.lng) {
                setManualLocation({ lat: clientToEdit.lat, lng: clientToEdit.lng });
            } else {
                setManualLocation(null);
            }
        } else {
            setIsEditing(null);
            setEditScope('full');
            setClientForm(buildClientFormState(profile?.id || ''));
            setManualLocation(null);
        }
        setIsModalOpen(true);
    };

    const handleOpenEmailModal = (client: Client) => {
        setEmailData({
            to: client.email || '',
            cc: '',
            subject: `Cotización Dental - ${client.name}`,
            message: `Estimados ${client.name},\n\nAdjunto lo solicitado.\n\nSaludos cordiales,\n${(profile as any)?.full_name || 'Dr. Alfredo Terraza'}`,
            clientName: client.name,
            clientId: client.id
        });
        setAttachment(null);
        setIsEmailModalOpen(true);
    };

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files && e.target.files[0]) {
            const file = e.target.files[0];
            if (file.size > 20 * 1024 * 1024) { // 20MB limit
                notify.warning('⚠️ El archivo es muy pesado. Máximo 20MB.');
                return;
            }
            setAttachment(file);
        }
    };

    const handleSendGmail = async (e: React.FormEvent) => {
        e.preventDefault();
        setSendingEmail(true);
        try {
            await sendGmailMessage({
                to: emailData.to,
                cc: emailData.cc,
                subject: emailData.subject,
                message: emailData.message,
                attachment,
                clientId: emailData.clientId,
                profileId: profile?.id
            });

            notify.success('¡Correo enviado exitosamente!');
            setIsEmailModalOpen(false);

        } catch (error: any) {
            console.error('Error sending email:', error);
            notify.error(`Error: ${error.message} `);
        } finally {
            setSendingEmail(false);
        }
    };

    const handleSaveClient = async (e: React.FormEvent) => {
        e.preventDefault();
        setSubmitting(true);
        const normalizedRut = normalizeRut(clientForm.rut);
        const sanitizedCreditDays = Math.max(0, Math.trunc(Number(clientForm.creditDays || 0)));
        const isCreditOnlyEdit = Boolean(isEditing && editScope === 'credit');

        // Always try to read from the input DOM value to capture latest typing.
        let finalAddress = (inputRef.current?.value || clientForm.address || '').trim();

        if (!isCreditOnlyEdit && (!clientForm.name || !normalizedRut || !clientForm.email || !clientForm.phone || !finalAddress || !clientForm.giro)) {
            notify.warning("⚠️ Todos los campos son obligatorios (Nombre, RUT, Email, Teléfono, Dirección, Giro), excepto las Notas.");
            setSubmitting(false);
            return;
        }
        if (!isCreditOnlyEdit && !clientForm.addressVerified) {
            notify.warning('⚠️ Selecciona la dirección desde las sugerencias de Google Maps.\n\nEscribe la calle y número, y elige una opción de la lista. Oficina, depto o edificio van en "Información adicional".');
            setSubmitting(false);
            inputRef.current?.focus();
            return;
        }
        if (!isCreditOnlyEdit && canAssignClientOwner && !clientForm.assignedSellerId) {
            notify.warning('Selecciona el vendedor asignado para este cliente.');
            setSubmitting(false);
            return;
        }

        // --- GEOCODING FALLBACK (DOBLE VERIFICACIÓN) ---
        // Si las coordenadas son las de Stgo Centro (default) o nulas, PERO tenemos dirección escrita...
        // ...usamos el Geocoder para obtener la ubicación real antes de guardar.
        let finalLat = manualLocation ? manualLocation.lat : clientForm.lat;
        let finalLng = manualLocation ? manualLocation.lng : clientForm.lng;

        const isDefaultLocation = Math.abs(finalLat - (-33.4489)) < 0.0001 && Math.abs(finalLng - (-70.6693)) < 0.0001;
        const hasAddress = finalAddress && finalAddress.length > 5;

        let finalComuna = clientForm.comuna;
        if ((!finalLat || !finalLng || isDefaultLocation) && hasAddress) {
            try {
                // console.log("⚠️ Coordenadas por defecto detectadas. Geocodificando dirección:", finalAddress);
                const geocoder = new google.maps.Geocoder();
                const { results } = await geocoder.geocode({ address: finalAddress + ', Chile' });

                if (results && results[0]) {
                    finalLat = results[0].geometry.location.lat();
                    finalLng = results[0].geometry.location.lng();

                    // Intentamos completar la Comuna si falta
                    if (!finalComuna) {
                        const place = results[0];
                        const components = place.address_components;
                        if (components) {
                            const comunaComponent = components.find((c: any) => c.types.includes('administrative_area_level_3'))
                                || components.find((c: any) => c.types.includes('locality'));
                            if (comunaComponent) {
                                finalComuna = comunaComponent.long_name;
                            }
                        }
                    }
                }
            } catch (geoError) {
                console.warn('Geocoding fallback failed:', geoError);
            }
        }
        // -----------------------------------------------

        try {
            if (isCreditOnlyEdit && isEditing) {
                const { error } = await supabase
                    .from('clients')
                    .update({ ...(canManageClientCredit ? { credit_days: sanitizedCreditDays } : {}) })
                    .eq('id', isEditing);

                if (error) throw error;
                notify.success('¡Días de crédito actualizados exitosamente!');
            } else if (isEditing) {
                const updatePayload =
                    {
                        name: clientForm.name,
                        rut: normalizedRut,
                        phone: clientForm.phone,
                        email: clientForm.email,
                        address: finalAddress,
                        lat: finalLat,
                        lng: finalLng,
                        notes: clientForm.notes,
                        giro: clientForm.giro,
                        ...(show3DentalClientFields ? {
                            doctor_specialty: clientForm.doctorSpecialty || null,
                            scanner_type: clientForm.scannerType || null,
                            printer_type: clientForm.printerType || null,
                            implant_systems: clientForm.implantSystems || null,
                            laboratory_partner: clientForm.laboratoryPartner || null
                        } : {}),
                        comuna: finalComuna,
                        office: clientForm.office,
                        ...(canManageDiscountPolicy ? { requires_discount_approval: clientForm.requiresDiscountApproval } : {}),
                        ...(canManageClientCredit ? { credit_days: sanitizedCreditDays } : {}),
                        ...(canAssignClientOwner ? { created_by: clientForm.assignedSellerId, pending_seller_email: null } : {})
                    };

                const { error } = await supabase
                    .from('clients')
                    .update(updatePayload)
                    .eq('id', isEditing);

                if (error) throw error;
                notify.success('¡Cliente actualizado exitosamente!');
            } else {
                // VERIFICACIÓN DE SEGURIDAD (RUT ÚNICO GLOBAL)
                const { data: rutCheck, error: rpcError } = await supabase.rpc('check_rut_exists', { queried_rut: normalizedRut });
                let result = rutCheck as any;

                if (rpcError) {
                    if (isMissingRutRpcError(rpcError)) {
                        result = await fallbackRutLookup(normalizedRut, profile?.id || null);
                    } else {
                        throw rpcError;
                    }
                }

                if (result && result.exists) {
                    notify.warning(`⚠️ DETENIDO: Este cliente ya existe en el sistema.\n\nEstá asignado al vendedor: ${result.owner_name || 'Desconocido'}\n\nPor políticas de la empresa, no puedes duplicar clientes de otros vendedores.`);
                    setSubmitting(false);
                    return;
                }

                const duplicateMatch = await findPotentialDuplicateClient({
                    rut: normalizedRut,
                    name: clientForm.name,
                    phone: clientForm.phone,
                    email: clientForm.email,
                    address: finalAddress,
                    purchase_contact: null,
                    comuna: finalComuna,
                    office: clientForm.office,
                    lat: finalLat,
                    lng: finalLng
                });

                if (duplicateMatch) {
                    notify.warning(`⚠️ DETENIDO: Ya existe una ficha muy similar para este cliente.\n\nCliente detectado: ${duplicateMatch.client.name}\nCoincidencia por: ${duplicateMatch.reasons.join(', ')}\n\nAbre la ficha existente y complétala en vez de crear una nueva.`);
                    setSubmitting(false);
                    return;
                }

                await saveClientWithDeduplication({
                    id: crypto.randomUUID(),
                    name: clientForm.name,
                    rut: normalizedRut,
                    phone: clientForm.phone,
                    email: clientForm.email,
                    address: finalAddress,
                    lat: finalLat,
                    lng: finalLng,
                    notes: clientForm.notes,
                    created_by: canAssignClientOwner ? clientForm.assignedSellerId : profile?.id,
                    pending_seller_email: null,
                    status: 'active',
                    zone: 'Santiago',
                    giro: clientForm.giro,
                    ...(show3DentalClientFields ? {
                        doctor_specialty: clientForm.doctorSpecialty || null,
                        scanner_type: clientForm.scannerType || null,
                        printer_type: clientForm.printerType || null,
                        implant_systems: clientForm.implantSystems || null,
                        laboratory_partner: clientForm.laboratoryPartner || null
                    } : {}),
                    comuna: finalComuna,
                    office: clientForm.office,
                    credit_days: 0,
                    ...(canManageDiscountPolicy ? { requires_discount_approval: clientForm.requiresDiscountApproval } : {})
                }, { onDuplicate: 'error' });

                notify.success('¡Cliente creado exitosamente!');
            }

            setIsModalOpen(false);
            fetchClients();

        } catch (error: any) {
            console.error('Error saving client:', error);
            if (isRutUniqueViolation(error)) {
                notify.warning(`⚠️ El RUT ${normalizedRut} ya pertenece a otro cliente del sistema.\n\nRevisa el RUT o busca la ficha existente en vez de duplicarla.`);
            } else {
                notify.error(`Error: ${getErrorMessage(error)}`);
            }
        } finally {
            setSubmitting(false);
        }
    };

    const handleDelete = async (id: string, name: string) => {
        if (!await confirmAction(`¿Estás seguro de eliminar a ${name}?\n\nEsta acción es irreversible y borrará todo su historial.`)) return;
        try {
            const { data: deletedRows, error } = await supabase
                .from('clients')
                .delete()
                .eq('id', id)
                .select('id');
            if (error) throw error;

            if (!deletedRows || deletedRows.length === 0) {
                notify.error('No se pudo eliminar el cliente. Puede que no tengas permisos o el registro ya no exista.');
                await fetchClients();
                return;
            }

            // Keep UI consistent immediately after successful delete.
            setClients((prev) => prev.filter((client) => client.id !== id));
            setSelectedClient((prev) => (prev?.id === id ? null : prev));
            setNeglectedData((prev) => {
                const next = { ...prev };
                delete next[id];
                return next;
            });
            fetchClients();
        } catch (error: any) {
            notify.error(`Error al eliminar: ${error.message} `);
        }
    };

    const handleReassignLead = async (clientId: string, clientName: string) => {
        if (!canReassignPoolLead) return;
        if (!poolAssigneeId) {
            notify.warning('Selecciona primero el vendedor destino para reasignar.');
            return;
        }
        const targetName = ownersById[poolAssigneeId] || 'vendedor seleccionado';
        const confirmed = await confirmAction(`Estás a punto de re-asignar este lead libre a la cartera de ${targetName}. ¿Confirmas?`);
        if (!confirmed) return;

        try {
            const { error } = await supabase
                .from('clients')
                .update({ created_by: poolAssigneeId, last_visit_date: null })
                .eq('id', clientId);
            if (error) throw error;
            notify.success(`Lead ${clientName} reasignado correctamente a ${targetName}.`);
            fetchClients();
        } catch (error: any) {
            notify.error(`Error al reasignar lead: ${error.message}`);
        }
    };

    const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        setImporting(true);
        const reader = new FileReader();

        reader.onload = async (evt) => {
            try {
                const bstr = evt.target?.result;
                const wb = XLSX.read(bstr, { type: 'binary' });
                const wsname = wb.SheetNames[0];
                const ws = wb.Sheets[wsname];
                const rows = XLSX.utils.sheet_to_json(ws) as any[];

                let successCount = 0;
                let errorCount = 0;
                let errors: string[] = [];
                const rejectedRows: Array<{ fila: number; motivo: string; vendedor: string; nombre: string; rut: string }> = [];
                let swappedRutNameRows = 0;

                if (rows.length === 0) {
                    notify.warning('El archivo está vacío.');
                    setImporting(false);
                    return;
                }

                if (!hasPermission('IMPORT_CLIENTS')) {
                    notify.error("Acceso denegado: No tienes permisos para importar clientes masivos.");
                    setImporting(false);
                    return;
                }

                const existingClientIndex = buildClientIndex(
                    await fetchAllClientRows<{ id: string; rut: string | null }>('id, rut')
                );
                const seenRuts = new Set<string>();
                const normalizedSellerMap = new globalThis.Map<string, any>();
                let insertedCount = 0;
                profiles.forEach((p) => {
                    const email = normalizeSellerToken(p.email || '');
                    const username = email.split('@')[0];
                    const fullName = normalizeSellerToken(p.full_name || '');
                    if (email) normalizedSellerMap.set(email, p);
                    if (username) normalizedSellerMap.set(username, p);
                    if (fullName) normalizedSellerMap.set(fullName, p);
                });

                if (profiles.length <= 1 && canViewAll) {
                    notify.warning('Advertencia: el sistema solo cargó 1 perfil de vendedor. Verifica permisos de lectura de perfiles antes de importar para evitar asignaciones incorrectas.');
                }

                for (let idx = 0; idx < rows.length; idx++) {
                    const row = rows[idx];
                    const rowNumber = idx + 2; // +2 because row 1 is header in Excel
                    const normalizedRow = buildNormalizedSheetRow(row as Record<string, unknown>);
                    const nombreCell = `${getSheetValue(normalizedRow, ['Nombre', 'Razón Social']) ?? ''}`.trim();
                    const rutCell = `${getSheetValue(normalizedRow, ['Rut']) ?? ''}`.trim();
                    let name = nombreCell;
                    let rutSource = rutCell;

                    // Some legacy files are exported with Nombre/Rut columns swapped.
                    if (looksLikeRutValue(nombreCell) && !looksLikeRutValue(rutCell)) {
                        name = rutCell;
                        rutSource = nombreCell;
                        swappedRutNameRows++;
                    }

                    const rut = looksLikeRutValue(rutSource) ? normalizeRut(rutSource).toUpperCase() : null;
                    const giroRaw = getSheetValue(normalizedRow, ['Giro']);
                    const addressRaw = getSheetValue(normalizedRow, ['Dirección']);
                    const officeRaw = getSheetValue(normalizedRow, ['Oficina', 'Depto', 'Oficina / Depto']);
                    const comunaRaw = getSheetValue(normalizedRow, ['Comuna', 'Ciudad']);
                    const phoneRaw = getSheetValue(normalizedRow, ['Teléfono']);
                    const emailRaw = getSheetValue(normalizedRow, ['Email']);
                    const purchaseContactRaw = getSheetValue(normalizedRow, ['Contacto']);
                    const notesRaw = getSheetValue(normalizedRow, ['Notas', 'Observaciones']);
                    const creditDaysRaw = getSheetValue(normalizedRow, ['Días de Crédito', 'Dias de Credito', 'Credit Days']);
                    const sellerRaw = `${getSheetValue(normalizedRow, ['Vendedor', 'Correo Vendedor', 'Vendedor Email']) ?? ''}`.trim();
                    const sellerToken = normalizeSellerToken(sellerRaw);
                    const hasSellerColumn = hasSheetColumn(normalizedRow, ['Vendedor', 'Correo Vendedor', 'Vendedor Email']);
                    const hasCreditDaysColumn = hasSheetColumn(normalizedRow, ['Días de Crédito', 'Dias de Credito', 'Credit Days']);
                    const giro = `${giroRaw ?? ''}`.trim();
                    const address = `${addressRaw ?? ''}`.trim();
                    const office = `${officeRaw ?? ''}`.trim();
                    const comuna = `${comunaRaw ?? ''}`.trim();
                    const phone = `${phoneRaw ?? ''}`.trim();
                    const email = `${emailRaw ?? ''}`.trim();
                    const purchase_contact = `${purchaseContactRaw ?? ''}`.trim();
                    const notes = `${notesRaw ?? ''}`.trim();
                    const existingClient = rut ? existingClientIndex.getByRut(rut) : null;

                    if (!name) {
                        errorCount++;
                        const reason = `Fila ${rowNumber} sin nombre`;
                        errors.push(`${reason}: ${JSON.stringify(row)}`);
                        rejectedRows.push({ fila: rowNumber, motivo: reason, vendedor: sellerRaw, nombre: name || '', rut: rut || '' });
                        continue;
                    }

                    if (!rut) {
                        errorCount++;
                        const reason = `Fila ${rowNumber}: RUT obligatorio para crear clientes`;
                        errors.push(reason);
                        rejectedRows.push({ fila: rowNumber, motivo: reason, vendedor: sellerRaw, nombre: name || '', rut: rut || '' });
                        continue;
                    }

                    if (seenRuts.has(rut)) {
                        errorCount++;
                        const reason = `Fila ${rowNumber}: RUT duplicado dentro del archivo (${rut})`;
                        errors.push(reason);
                        rejectedRows.push({ fila: rowNumber, motivo: reason, vendedor: sellerRaw, nombre: name || '', rut: rut || '' });
                        continue;
                    }
                    seenRuts.add(rut);

                    const foundProfile = sellerToken ? normalizedSellerMap.get(sellerToken) : null;
                    const looksLikeEmail = sellerToken ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sellerToken) : false;
                    if (!sellerToken) {
                        errorCount++;
                        const reason = `Fila ${rowNumber}: vendedor obligatorio (columna "Vendedor" vacía)`;
                        errors.push(reason);
                        rejectedRows.push({ fila: rowNumber, motivo: reason, vendedor: sellerRaw, nombre: name || '', rut: rut || '' });
                        continue;
                    }
                    if (sellerToken && !foundProfile && !looksLikeEmail) {
                        errorCount++;
                        const reason = `Fila ${rowNumber}: vendedor no encontrado (${sellerRaw}). Usa correo corporativo o nombre exacto del perfil.`;
                        errors.push(reason);
                        rejectedRows.push({ fila: rowNumber, motivo: reason, vendedor: sellerRaw, nombre: name || '', rut: rut || '' });
                        continue;
                    }
                    const assignedSellerId = foundProfile?.id || null;

                    const missingRequiredFields: string[] = [];
                    if (isBlankSpreadsheetValue(giroRaw)) missingRequiredFields.push('Giro');
                    if (isBlankSpreadsheetValue(addressRaw)) missingRequiredFields.push('Dirección');
                    if (isBlankSpreadsheetValue(officeRaw)) missingRequiredFields.push('Oficina');
                    if (isBlankSpreadsheetValue(comunaRaw)) missingRequiredFields.push('Comuna');
                    if (isBlankSpreadsheetValue(phoneRaw)) missingRequiredFields.push('Teléfono');
                    if (isBlankSpreadsheetValue(emailRaw)) missingRequiredFields.push('Email');
                    if (isBlankSpreadsheetValue(purchaseContactRaw)) missingRequiredFields.push('Contacto');

                    if (missingRequiredFields.length > 0) {
                        errorCount++;
                        const reason = `Fila ${rowNumber}: faltan campos obligatorios (${missingRequiredFields.join(', ')})`;
                        errors.push(reason);
                        rejectedRows.push({ fila: rowNumber, motivo: reason, vendedor: sellerRaw, nombre: name || '', rut: rut || '' });
                        continue;
                    }

                    if (existingClient) {
                        errorCount++;
                        const reason = `Fila ${rowNumber}: el cliente con RUT ${rut} ya existe. Usa el botón "Actualizar cartera".`;
                        errors.push(reason);
                        rejectedRows.push({ fila: rowNumber, motivo: reason, vendedor: sellerRaw, nombre: name || '', rut: rut || '' });
                        continue;
                    }

                    let parsedCreditDays: number | null = null;
                    if (hasCreditDaysColumn && !isBlankSpreadsheetValue(creditDaysRaw)) {
                        const rawCreditDaysText = `${creditDaysRaw ?? ''}`.trim();
                        const candidateCreditDays = Number(rawCreditDaysText.replace(',', '.'));
                        if (!Number.isFinite(candidateCreditDays) || candidateCreditDays < 0 || !Number.isInteger(candidateCreditDays)) {
                            errorCount++;
                            const reason = `Fila ${rowNumber}: días de crédito inválidos (${rawCreditDaysText})`;
                            errors.push(reason);
                            rejectedRows.push({ fila: rowNumber, motivo: reason, vendedor: sellerRaw, nombre: name || '', rut: rut || '' });
                            continue;
                        }
                        parsedCreditDays = candidateCreditDays;
                    }

                    try {
                        const insertPayload: ClientInsert = {
                            name,
                            rut,
                            giro: giro || null,
                            address,
                            comuna: comuna || null,
                            phone: phone || null,
                            email: email || null,
                            purchase_contact: purchase_contact || null,
                            created_by: assignedSellerId,
                            pending_seller_email: assignedSellerId ? null : sellerToken,
                            status: 'active',
                            zone: 'Santiago',
                            lat: SANTIAGO_CENTER.lat,
                            lng: SANTIAGO_CENTER.lng,
                            office: office || null,
                            credit_days: parsedCreditDays ?? 0,
                            notes: notes || 'Importado vía Excel'
                        };

                        const { error: insertError } = await supabase
                            .from('clients')
                            .insert(insertPayload);
                        if (insertError) throw insertError;

                        insertedCount++;
                        successCount++;
                    } catch (err: any) {
                        errorCount++;
                        const reason = `Error al crear ${name || 'cliente'}: ${err.message}`;
                        errors.push(reason);
                        rejectedRows.push({
                            fila: rowNumber,
                            motivo: reason,
                            vendedor: sellerRaw,
                            nombre: name || '',
                            rut: rut || ''
                        });
                    }
                }

                void showMessage(
                    `Importación Finalizada.\n\n` +
                    `✅ Exitosos: ${successCount}\n` +
                    `🆕 Creados: ${insertedCount}\n` +
                    `❌ Errores: ${errorCount}\n\n` +
                    `${errorCount > 0 ? 'Revisa la consola para detalles de errores.' : ''}`
                );
                if (swappedRutNameRows > 0) {
                    notify.info(`Aviso: se detectaron ${swappedRutNameRows} filas con columnas Nombre/Rut invertidas y se corrigieron automáticamente.`);
                }
                if (errors.length > 0) console.error("Excel Import Errors:", errors);
                if (rejectedRows.length > 0) {
                    const rejectedWb = XLSX.utils.book_new();
                    const rejectedWs = XLSX.utils.json_to_sheet(rejectedRows, {
                        header: ['fila', 'motivo', 'vendedor', 'nombre', 'rut']
                    });
                    XLSX.utils.book_append_sheet(rejectedWb, rejectedWs, 'Rechazados');
                    XLSX.writeFile(rejectedWb, 'clientes_importacion_rechazados.xlsx');
                }

                setImporting(false);
                if (csvInputRef.current) csvInputRef.current.value = '';
                fetchClients();

            } catch (err) {
                console.error("Excel Parse Error:", err);
                notify.error("Error al leer el archivo Excel. Asegúrate de que sea un archivo .xlsx válido.");
                setImporting(false);
            }
        };

        reader.readAsBinaryString(file);
    };

    const handleUpdateFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        setUpdatingClients(true);
        const reader = new FileReader();

        reader.onload = async (evt) => {
            try {
                const bstr = evt.target?.result;
                const wb = XLSX.read(bstr, { type: 'binary' });
                const wsname = wb.SheetNames[0];
                const ws = wb.Sheets[wsname];
                const rows = XLSX.utils.sheet_to_json(ws) as any[];

                let successCount = 0;
                let errorCount = 0;
                let errors: string[] = [];
                const rejectedRows: Array<{ fila: number; motivo: string; vendedor: string; nombre: string; rut: string }> = [];
                let swappedRutNameRows = 0;

                if (rows.length === 0) {
                    notify.warning('El archivo está vacío.');
                    setUpdatingClients(false);
                    return;
                }

                if (!hasPermission('IMPORT_CLIENTS')) {
                    notify.error("Acceso denegado: No tienes permisos para actualizar clientes masivos.");
                    setUpdatingClients(false);
                    return;
                }

                const existingClientIndex = buildClientIndex(await fetchAllClientRows<Client>('*'));
                const seenRuts = new Set<string>();
                const normalizedSellerMap = new globalThis.Map<string, any>();
                let insertedCount = 0;
                let updatedCount = 0;
                let skippedCount = 0;
                profiles.forEach((p) => {
                    const email = normalizeSellerToken(p.email || '');
                    const username = email.split('@')[0];
                    const fullName = normalizeSellerToken(p.full_name || '');
                    if (email) normalizedSellerMap.set(email, p);
                    if (username) normalizedSellerMap.set(username, p);
                    if (fullName) normalizedSellerMap.set(fullName, p);
                });

                if (profiles.length <= 1 && canViewAll) {
                    notify.warning('Advertencia: el sistema solo cargó 1 perfil de vendedor. Verifica permisos de lectura de perfiles antes de importar para evitar asignaciones incorrectas.');
                }

                for (let idx = 0; idx < rows.length; idx++) {
                    const row = rows[idx];
                    const rowNumber = idx + 2;
                    const normalizedRow = buildNormalizedSheetRow(row as Record<string, unknown>);
                    const clientId = `${getSheetValue(normalizedRow, ['ID']) ?? ''}`.trim();
                    const nombreCell = `${getSheetValue(normalizedRow, ['Nombre', 'Razón Social']) ?? ''}`.trim();
                    const rutCell = `${getSheetValue(normalizedRow, ['Rut']) ?? ''}`.trim();
                    let name = nombreCell;
                    let rutSource = rutCell;

                    if (looksLikeRutValue(nombreCell) && !looksLikeRutValue(rutCell)) {
                        name = rutCell;
                        rutSource = nombreCell;
                        swappedRutNameRows++;
                    }

                    const rut = looksLikeRutValue(rutSource) ? normalizeRut(rutSource).toUpperCase() : null;
                    const giroRaw = getSheetValue(normalizedRow, ['Giro']);
                    const addressRaw = getSheetValue(normalizedRow, ['Dirección']);
                    const officeRaw = getSheetValue(normalizedRow, ['Oficina', 'Depto', 'Oficina / Depto']);
                    const comunaRaw = getSheetValue(normalizedRow, ['Comuna', 'Ciudad']);
                    const phoneRaw = getSheetValue(normalizedRow, ['Teléfono']);
                    const emailRaw = getSheetValue(normalizedRow, ['Email']);
                    const purchaseContactRaw = getSheetValue(normalizedRow, ['Contacto']);
                    const notesRaw = getSheetValue(normalizedRow, ['Notas', 'Observaciones']);
                    const creditDaysRaw = getSheetValue(normalizedRow, ['Días de Crédito', 'Dias de Credito', 'Credit Days']);
                    const sellerRaw = `${getSheetValue(normalizedRow, ['Vendedor', 'Correo Vendedor', 'Vendedor Email']) ?? ''}`.trim();
                    const sellerToken = normalizeSellerToken(sellerRaw);
                    const hasSellerColumn = hasSheetColumn(normalizedRow, ['Vendedor', 'Correo Vendedor', 'Vendedor Email']);
                    const hasCreditDaysColumn = hasSheetColumn(normalizedRow, ['Días de Crédito', 'Dias de Credito', 'Credit Days']);
                    const giro = `${giroRaw ?? ''}`.trim();
                    const address = `${addressRaw ?? ''}`.trim();
                    const office = `${officeRaw ?? ''}`.trim();
                    const comuna = `${comunaRaw ?? ''}`.trim();
                    const phone = `${phoneRaw ?? ''}`.trim();
                    const email = `${emailRaw ?? ''}`.trim();
                    const purchase_contact = `${purchaseContactRaw ?? ''}`.trim();
                    const notes = `${notesRaw ?? ''}`.trim();

                    const existingClient = clientId
                        ? existingClientIndex.getById(clientId)
                        : rut
                            ? existingClientIndex.getByRut(rut)
                            : null;

                    if (!existingClient && !name) {
                        errorCount++;
                        const reason = `Fila ${rowNumber} sin nombre`;
                        errors.push(`${reason}: ${JSON.stringify(row)}`);
                        rejectedRows.push({ fila: rowNumber, motivo: reason, vendedor: sellerRaw, nombre: name || '', rut: rut || '' });
                        continue;
                    }

                    if (rut && !existingClient) {
                        if (seenRuts.has(rut)) {
                            errorCount++;
                            const reason = `Fila ${rowNumber}: RUT duplicado dentro del archivo (${rut})`;
                            errors.push(reason);
                            rejectedRows.push({ fila: rowNumber, motivo: reason, vendedor: sellerRaw, nombre: name || '', rut: rut || '' });
                            continue;
                        }
                        seenRuts.add(rut);
                    }

                    const foundProfile = sellerToken ? normalizedSellerMap.get(sellerToken) : null;
                    const looksLikeEmail = sellerToken ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sellerToken) : false;
                    if (!existingClient && !sellerToken) {
                        errorCount++;
                        const reason = `Fila ${rowNumber}: vendedor obligatorio (columna "Vendedor" vacía)`;
                        errors.push(reason);
                        rejectedRows.push({ fila: rowNumber, motivo: reason, vendedor: sellerRaw, nombre: name || '', rut: rut || '' });
                        continue;
                    }
                    if (sellerToken && !foundProfile && !looksLikeEmail) {
                        errorCount++;
                        const reason = `Fila ${rowNumber}: vendedor no encontrado (${sellerRaw}). Usa correo corporativo o nombre exacto del perfil.`;
                        errors.push(reason);
                        rejectedRows.push({ fila: rowNumber, motivo: reason, vendedor: sellerRaw, nombre: name || '', rut: rut || '' });
                        continue;
                    }
                    const assignedSellerId = foundProfile?.id || null;
                    let parsedCreditDays: number | null = null;
                    if (hasCreditDaysColumn && !isBlankSpreadsheetValue(creditDaysRaw)) {
                        const rawCreditDaysText = `${creditDaysRaw ?? ''}`.trim();
                        const candidateCreditDays = Number(rawCreditDaysText.replace(',', '.'));
                        if (!Number.isFinite(candidateCreditDays) || candidateCreditDays < 0 || !Number.isInteger(candidateCreditDays)) {
                            errorCount++;
                            const reason = `Fila ${rowNumber}: días de crédito inválidos (${rawCreditDaysText})`;
                            errors.push(reason);
                            rejectedRows.push({ fila: rowNumber, motivo: reason, vendedor: sellerRaw, nombre: name || existingClient?.name || '', rut: rut || existingClient?.rut || '' });
                            continue;
                        }
                        parsedCreditDays = candidateCreditDays;
                    }

                    try {
                        if (existingClient) {
                            const updatePayload: ClientUpdate = {};

                            if (name) updatePayload.name = name;
                            if (!isBlankSpreadsheetValue(giroRaw)) updatePayload.giro = giro || null;
                            if (!isBlankSpreadsheetValue(addressRaw)) updatePayload.address = address || null;
                            if (!isBlankSpreadsheetValue(officeRaw)) updatePayload.office = office || null;
                            if (!isBlankSpreadsheetValue(comunaRaw)) updatePayload.comuna = comuna || null;
                            if (!isBlankSpreadsheetValue(phoneRaw)) updatePayload.phone = phone || null;
                            if (!isBlankSpreadsheetValue(emailRaw)) updatePayload.email = email || null;
                            if (!isBlankSpreadsheetValue(purchaseContactRaw)) updatePayload.purchase_contact = purchase_contact || null;
                            if (!isBlankSpreadsheetValue(notesRaw)) updatePayload.notes = notes || null;
                            if (parsedCreditDays !== null) updatePayload.credit_days = parsedCreditDays;
                            if (hasSellerColumn && sellerToken) {
                                updatePayload.created_by = assignedSellerId;
                                updatePayload.pending_seller_email = assignedSellerId ? null : sellerToken;
                            }

                            if (Object.keys(updatePayload).length === 0) {
                                skippedCount++;
                                continue;
                            }

                            const { data: updatedClient, error: updateError } = await (supabase.from('clients') as any)
                                .update(updatePayload)
                                .eq('id', existingClient.id)
                                .select()
                                .single();
                            if (updateError) throw updateError;

                            existingClientIndex.put(updatedClient as Client);

                            updatedCount++;
                            successCount++;
                            continue;
                        }

                        const insertPayload: ClientInsert = {
                            name,
                            rut,
                            giro: giro || null,
                            address: address || 'Dirección por actualizar',
                            comuna: comuna || null,
                            phone: phone || null,
                            email: email || null,
                            purchase_contact: purchase_contact || null,
                            created_by: assignedSellerId,
                            pending_seller_email: assignedSellerId ? null : sellerToken,
                            status: 'active',
                            zone: 'Santiago',
                            lat: SANTIAGO_CENTER.lat,
                            lng: SANTIAGO_CENTER.lng,
                            office: office || null,
                            credit_days: parsedCreditDays ?? 0,
                            notes: notes || 'Importado vía Excel'
                        };

                        if (insertPayload.rut) {
                            const { data: insertedClient, error: insertError } = await (supabase.from('clients') as any)
                                .insert(insertPayload)
                                .select()
                                .single();

                            if (insertError) {
                                if (!isRutUniqueViolation(insertError)) throw insertError;

                                const duplicateByRut = existingClientIndex.getByRut(insertPayload.rut);
                                if (!duplicateByRut) throw insertError;

                                const { data: updatedClient, error: retryUpdateError } = await (supabase.from('clients') as any)
                                    .update({
                                        name: insertPayload.name,
                                        giro: insertPayload.giro,
                                        address: insertPayload.address,
                                        comuna: insertPayload.comuna,
                                        phone: insertPayload.phone,
                                        email: insertPayload.email,
                                        purchase_contact: insertPayload.purchase_contact,
                                        created_by: insertPayload.created_by,
                                        pending_seller_email: insertPayload.pending_seller_email,
                                        office: insertPayload.office,
                                        credit_days: insertPayload.credit_days,
                                        notes: insertPayload.notes
                                    })
                                    .eq('id', duplicateByRut.id)
                                    .select()
                                    .single();
                                if (retryUpdateError) throw retryUpdateError;

                                existingClientIndex.put(updatedClient as Client);

                                updatedCount++;
                                successCount++;
                                continue;
                            }

                            existingClientIndex.put(insertedClient as Client);
                        } else {
                            const duplicateLookupPayload = {
                                rut: insertPayload.rut ?? null,
                                name: insertPayload.name,
                                email: insertPayload.email ?? null,
                                phone: insertPayload.phone ?? null,
                                address: insertPayload.address ?? null,
                                purchase_contact: insertPayload.purchase_contact ?? null,
                                comuna: insertPayload.comuna ?? null,
                                office: insertPayload.office ?? null,
                                lat: insertPayload.lat ?? null,
                                lng: insertPayload.lng ?? null
                            };
                            const duplicateMatch = findDuplicateClientInList(duplicateLookupPayload, existingClientIndex.values());
                            if (duplicateMatch) {
                                const { data: updatedClient, error: updateError } = await (supabase.from('clients') as any)
                                    .update({
                                        name: insertPayload.name,
                                        giro: insertPayload.giro,
                                        address: insertPayload.address,
                                        comuna: insertPayload.comuna,
                                        phone: insertPayload.phone,
                                        email: insertPayload.email,
                                        purchase_contact: insertPayload.purchase_contact,
                                        created_by: insertPayload.created_by,
                                        pending_seller_email: insertPayload.pending_seller_email,
                                        office: insertPayload.office,
                                        notes: `${duplicateMatch.client.notes || ''}`.trim()
                                            ? `${duplicateMatch.client.notes || ''} | ${insertPayload.notes || ''}`.replace(/^\s*\|\s*|\s*\|\s*$/g, '')
                                            : insertPayload.notes || null
                                    })
                                    .eq('id', duplicateMatch.client.id)
                                    .select()
                                    .single();
                                if (updateError) throw updateError;

                                existingClientIndex.put(updatedClient as Client);

                                updatedCount++;
                            } else {
                                const { data: insertedClient, error: insertError } = await (supabase.from('clients') as any)
                                    .insert(insertPayload)
                                    .select()
                                    .single();
                                if (insertError) throw insertError;
                                existingClientIndex.put(insertedClient as Client);
                                insertedCount++;
                            }
                        }

                        successCount++;
                    } catch (err: any) {
                        errorCount++;
                        const reason = `Error al guardar ${name || existingClient?.name || 'cliente'}: ${err.message}`;
                        errors.push(reason);
                        rejectedRows.push({
                            fila: rowNumber,
                            motivo: reason,
                            vendedor: sellerRaw,
                            nombre: name || existingClient?.name || '',
                            rut: rut || existingClient?.rut || ''
                        });
                    }
                }

                void showMessage(
                    `Actualización Finalizada.\n\n` +
                    `✅ Exitosos: ${successCount}\n` +
                    `🆕 Creados: ${insertedCount}\n` +
                    `🔁 Actualizados: ${updatedCount}\n` +
                    `⏭️ Sin cambios: ${skippedCount}\n` +
                    `❌ Errores: ${errorCount}\n\n` +
                    `${errorCount > 0 ? 'Revisa la consola para detalles de errores.' : ''}`
                );
                if (swappedRutNameRows > 0) {
                    notify.info(`Aviso: se detectaron ${swappedRutNameRows} filas con columnas Nombre/Rut invertidas y se corrigieron automáticamente.`);
                }
                if (errors.length > 0) console.error("Client Update Excel Errors:", errors);
                if (rejectedRows.length > 0) {
                    const rejectedWb = XLSX.utils.book_new();
                    const rejectedWs = XLSX.utils.json_to_sheet(rejectedRows, {
                        header: ['fila', 'motivo', 'vendedor', 'nombre', 'rut']
                    });
                    XLSX.utils.book_append_sheet(rejectedWb, rejectedWs, 'Rechazados');
                    XLSX.writeFile(rejectedWb, 'clientes_actualizacion_rechazados.xlsx');
                }

                if (updateInputRef.current) updateInputRef.current.value = '';
                fetchClients();
            } catch (err) {
                console.error("Client Update Excel Parse Error:", err);
                notify.error("Error al leer el archivo Excel de actualización. Asegúrate de que sea un archivo .xlsx válido.");
            } finally {
                setUpdatingClients(false);
            }
        };

        reader.readAsBinaryString(file);
    };

    const downloadTemplate = () => {
        const headers = ['Nombre', 'Rut', 'Giro', 'Dirección', 'Oficina', 'Comuna', 'Teléfono', 'Email', 'Contacto', 'Vendedor', 'Días de Crédito', 'Notas'];
        const data = [
            ['Exemplo Dental Ltda', '76.123.456-7', 'Clinica Dental', 'Av Providencia 1234, Providencia', 'Oficina 402', 'Providencia', '+56912345678', 'contacto@clinica.cl', 'Juan Perez', profile?.email || 'vendedor@empresa.cl', 30, 'Cliente nuevo importado masivamente']
        ];

        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.aoa_to_sheet([headers, ...data]);
        XLSX.utils.book_append_sheet(wb, ws, 'Clientes');
        XLSX.writeFile(wb, 'plantilla_clientes_crm.xlsx');
    };

    const downloadUpdateTemplate = () => {
        const headers = ['ID', 'Nombre', 'Rut', 'Giro', 'Dirección', 'Oficina', 'Comuna', 'Teléfono', 'Email', 'Contacto', 'Vendedor', 'Días de Crédito', 'Notas'];
        const data = [
            ['', '', '76.123.456-7', '', '', '', '', '', '', '', profile?.email || 'vendedor@empresa.cl', '', 'Completa solo las columnas que quieras actualizar']
        ];

        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.aoa_to_sheet([headers, ...data]);
        XLSX.utils.book_append_sheet(wb, ws, 'Actualizacion');
        XLSX.writeFile(wb, 'plantilla_actualizacion_clientes.xlsx');
    };

    const ownersById = useMemo(() => {
        const map: Record<string, string> = {};
        profiles.forEach((p) => {
            if (!p?.id) return;
            map[p.id] = p.full_name || p.email || 'Sin asignar';
        });
        return map;
    }, [profiles]);

    const sellerOptions = useMemo(
        () => profiles.filter((p) => ASSIGNABLE_ROLES.includes((p.role || '').toLowerCase())),
        [profiles]
    );

    const getClientFollowupSeverity = (client: Client): 'normal' | 'warning' | 'critical' => {
        const days = neglectedData[client.id] ?? 0;
        const isProspect = isProspectStatus(client.status);
        const warningDays = isProspect ? clientFollowupSettings.prospect_warning_days : clientFollowupSettings.active_warning_days;
        const criticalDays = isProspect ? clientFollowupSettings.prospect_critical_days : clientFollowupSettings.active_critical_days;

        if (days >= criticalDays) return 'critical';
        if (days >= warningDays) return 'warning';
        return 'normal';
    };

    // La busqueda y los filtros se resuelven en la base, de modo que lo recibido ya es
    // el conjunto que corresponde mostrar.
    const filteredClients = clients;

    // Se agrupa sobre los candidatos de toda la cartera, no sobre la pagina: dos
    // duplicados en paginas distintas deben seguir detectandose.
    const duplicateGroups = useMemo(
        () => computeDuplicateClientGroups(duplicateCandidates),
        [duplicateCandidates]
    );

    const hiddenDuplicateClientIds = useMemo(() => {
        const ids = new Set<string>();
        duplicateGroups.forEach((group) => {
            group.duplicates.forEach((duplicate) => ids.add(duplicate.id));
        });
        return ids;
    }, [duplicateGroups]);

    const duplicateCountByPrimaryId = useMemo(() => {
        const map: Record<string, number> = {};
        duplicateGroups.forEach((group) => {
            map[group.primary.id] = group.duplicates.length;
        });
        return map;
    }, [duplicateGroups]);

    const displayedClients = useMemo(
        () => filteredClients.filter((client) => !hiddenDuplicateClientIds.has(client.id)),
        [filteredClients, hiddenDuplicateClientIds]
    );

    const downloadCreditDaysList = async () => {
        if (clientStats.total === 0) {
            notify.warning('No hay clientes cargados en esta vista para exportar.');
            return;
        }

        if (exporting) return;
        setExporting(true);
        try {
            // La exportacion cubre todo lo filtrado, no solo la pagina visible.
            const { clients: exportables } = await fetchAllMatchingClients();

            const headers = ['ID', 'RUT', 'Nombre', 'Días de Crédito'];
            const data = exportables.map((client) => [
                client.id,
                client.rut || '',
                client.name,
                client.credit_days ?? ''
            ]);

            const wb = XLSX.utils.book_new();
            const ws = XLSX.utils.aoa_to_sheet([headers, ...data]);
            XLSX.utils.book_append_sheet(wb, ws, 'Clientes');
            XLSX.writeFile(wb, 'clientes_dias_credito.xlsx');
        } catch (error) {
            console.error('Error exporting credit days:', error);
            notify.error(`No se pudo generar el listado de días de crédito: ${getErrorMessage(error)}`);
        } finally {
            setExporting(false);
        }
    };

    const exportClientsList = async () => {
        if (clientStats.total === 0) {
            notify.warning('No hay clientes visibles para exportar.');
            return;
        }

        if (exporting) return;
        setExporting(true);
        try {
            const { clients: exportables, daysById } = await fetchAllMatchingClients();

            const exportRows = exportables.map((client) => ({
                ID: client.id,
                RUT: normalizeRut(client.rut || ''),
                'Razón Social': client.name,
                Estado: client.status || '',
                Giro: client.giro || '',
                Dirección: client.address || '',
                'Oficina / Depto': client.office || '',
                Comuna: client.comuna || '',
                Teléfono: client.phone || '',
                Email: client.email || '',
                Contacto: client.purchase_contact || '',
                'Días de Crédito': client.credit_days ?? 0,
                'Última visita': client.last_visit_date ? new Date(client.last_visit_date).toLocaleDateString('es-CL') : '',
                'Días sin actividad': daysById[client.id] ?? '',
                'Vendedor Asignado': ownersById[client.created_by || ''] || client.pending_seller_email || 'Sin asignar',
                Notas: client.notes || ''
            }));

            const workbook = XLSX.utils.book_new();
            const worksheet = XLSX.utils.json_to_sheet(exportRows, {
                header: [
                    'ID',
                    'RUT',
                    'Razón Social',
                    'Estado',
                    'Giro',
                    'Dirección',
                    'Oficina / Depto',
                    'Comuna',
                    'Teléfono',
                    'Email',
                    'Contacto',
                    'Días de Crédito',
                    'Última visita',
                    'Días sin actividad',
                    'Vendedor Asignado',
                    'Notas'
                ]
            });
            XLSX.utils.book_append_sheet(workbook, worksheet, 'Clientes');

            const timestamp = new Date().toISOString().slice(0, 10);
            XLSX.writeFile(workbook, `clientes_export_${timestamp}.xlsx`);
        } catch (error) {
            console.error('Error exporting clients:', error);
            notify.error(`No se pudo exportar la cartera: ${getErrorMessage(error)}`);
        } finally {
            setExporting(false);
        }
    };

    const handleCreditDaysUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        if (!canManageClientCredit) {
            notify.error('Acceso denegado: Solo admin, jefe o facturador pueden importar días de crédito.');
            if (creditDaysInputRef.current) creditDaysInputRef.current.value = '';
            return;
        }

        setCreditDaysImporting(true);
        const reader = new FileReader();

        reader.onload = async (evt) => {
            try {
                const bstr = evt.target?.result;
                const wb = XLSX.read(bstr, { type: 'binary' });
                const wsname = wb.SheetNames[0];
                const ws = wb.Sheets[wsname];
                const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });

                if (rows.length === 0) {
                    notify.warning('El archivo está vacío.');
                    return;
                }

                const normalizedHeaders = new Set(
                    Object.keys(rows[0] || {}).map((header) => normalizeSheetHeader(header))
                );
                const hasIdHeader = normalizedHeaders.has('id');
                const hasRutHeader = normalizedHeaders.has('rut');
                const hasCreditDaysHeader = normalizedHeaders.has('dias de credito') || normalizedHeaders.has('credit days');

                if ((!hasIdHeader && !hasRutHeader) || !hasCreditDaysHeader) {
                    notify.warning('Formato inválido. El archivo debe incluir las columnas "ID" o "RUT" y "Días de Crédito".');
                    return;
                }

                let updatedCount = 0;
                let skippedCount = 0;
                let errorCount = 0;
                const rejectedRows: Array<{ fila: number; motivo: string; id: string; rut: string; nombre: string; dias_credito: string }> = [];

                for (let idx = 0; idx < rows.length; idx++) {
                    const row = rows[idx];
                    const rowNumber = idx + 2;
                    const normalizedRow = buildNormalizedSheetRow(row);
                    const clientId = `${normalizedRow['id'] ?? ''}`.trim();
                    const rutRaw = `${normalizedRow['rut'] ?? ''}`.trim();
                    const clientName = `${normalizedRow['nombre'] ?? ''}`.trim();
                    const creditDaysRaw = normalizedRow['dias de credito'];
                    const creditDaysText = `${creditDaysRaw ?? ''}`.trim();

                    if (!clientId && !rutRaw) {
                        errorCount++;
                        rejectedRows.push({
                            fila: rowNumber,
                            motivo: 'Fila sin ID ni RUT para identificar al cliente',
                            id: clientId,
                            rut: rutRaw,
                            nombre: clientName,
                            dias_credito: creditDaysText
                        });
                        continue;
                    }

                    if (isBlankSpreadsheetValue(creditDaysRaw)) {
                        skippedCount++;
                        continue;
                    }

                    const parsedCreditDays = Number(creditDaysText.replace(',', '.'));
                    if (!Number.isFinite(parsedCreditDays) || parsedCreditDays < 0 || !Number.isInteger(parsedCreditDays)) {
                        errorCount++;
                        rejectedRows.push({
                            fila: rowNumber,
                            motivo: 'Días de crédito inválidos. Usa un entero mayor o igual a 0',
                            id: clientId,
                            rut: rutRaw,
                            nombre: clientName,
                            dias_credito: creditDaysText
                        });
                        continue;
                    }

                    try {
                        let updateQuery = supabase
                            .from('clients')
                            .update({ credit_days: parsedCreditDays })
                            .select('id');

                        if (clientId) {
                            updateQuery = updateQuery.eq('id', clientId);
                        } else {
                            const normalizedRut = looksLikeRutValue(rutRaw) ? normalizeRut(rutRaw).toUpperCase() : rutRaw;
                            updateQuery = updateQuery.eq('rut', normalizedRut);
                        }

                        const { data: updatedRows, error } = await updateQuery;
                        if (error) throw error;

                        if (!updatedRows || updatedRows.length === 0) {
                            errorCount++;
                            rejectedRows.push({
                                fila: rowNumber,
                                motivo: 'Cliente no encontrado o sin permisos para actualizar',
                                id: clientId,
                                rut: rutRaw,
                                nombre: clientName,
                                dias_credito: creditDaysText
                            });
                            continue;
                        }

                        updatedCount++;
                    } catch (error: any) {
                        errorCount++;
                        rejectedRows.push({
                            fila: rowNumber,
                            motivo: `Error al actualizar: ${error.message}`,
                            id: clientId,
                            rut: rutRaw,
                            nombre: clientName,
                            dias_credito: creditDaysText
                        });
                    }
                }

                void showMessage(
                    `Importación de días de crédito finalizada.\n\n` +
                    `✅ Actualizados: ${updatedCount}\n` +
                    `⏭️ Omitidos sin valor: ${skippedCount}\n` +
                    `❌ Errores: ${errorCount}`
                );

                if (rejectedRows.length > 0) {
                    const rejectedWb = XLSX.utils.book_new();
                    const rejectedWs = XLSX.utils.json_to_sheet(rejectedRows, {
                        header: ['fila', 'motivo', 'id', 'rut', 'nombre', 'dias_credito']
                    });
                    XLSX.utils.book_append_sheet(rejectedWb, rejectedWs, 'Rechazados');
                    XLSX.writeFile(rejectedWb, 'clientes_dias_credito_rechazados.xlsx');
                }

                fetchClients();
            } catch (error) {
                console.error('Credit days import error:', error);
                notify.error('Error al leer el archivo Excel de días de crédito. Verifica que sea un .xlsx válido.');
            } finally {
                setCreditDaysImporting(false);
                if (creditDaysInputRef.current) creditDaysInputRef.current.value = '';
            }
        };

        reader.readAsBinaryString(file);
    };

    // Los indicadores describen el conjunto filtrado completo, calculado en la base,
    // no la pagina que se esta viendo.
    const clientStats = clientTotals;

    const totalClientPages = Math.max(1, Math.ceil(clientStats.total / CLIENTS_PAGE_SIZE));

    // Si al recargar la cartera el conjunto encoge, la pagina actual puede quedar vacia.
    useEffect(() => {
        if (currentPage > totalClientPages) setCurrentPage(totalClientPages);
    }, [currentPage, totalClientPages]);

    const handleMergeDuplicateGroup = async (groupId: string) => {
        const targetGroup = duplicateGroups.find((group) => group.id === groupId);
        if (!targetGroup) return;

        const duplicateSummary = targetGroup.duplicates
            .map((client) => {
                const reasons = targetGroup.reasonsByClientId[client.id] || [];
                return `- ${client.name} (${client.email || client.phone || client.address || 'sin referencia'}) [${reasons.map(formatDuplicateReasonLabel).join(', ')}]`;
            })
            .join('\n');

        const confirmed = await confirmAction(
            `Se fusionará este grupo en la ficha principal:\n\nPrincipal: ${targetGroup.primary.name}\n\nDuplicados:\n${duplicateSummary}\n\nEsta acción moverá historial y eliminará las fichas sobrantes.`
        );
        if (!confirmed) return;

        setMergingDuplicateGroupId(groupId);
        try {
            await mergeClientDuplicates(targetGroup.primary, targetGroup.duplicates);
            notify.success(`Grupo fusionado correctamente. Principal conservado: ${targetGroup.primary.name}.`);
            await fetchClients();
        } catch (error) {
            console.error('Error merging duplicate client group:', error);
            notify.error(`No se pudo fusionar el grupo: ${getErrorMessage(error)}`);
        } finally {
            setMergingDuplicateGroupId(null);
        }
    };

    return (
        <div className="space-y-6 sm:space-y-8 w-full mx-auto sm:px-6 lg:px-8">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 md:gap-6">
                <div className="min-w-0">
                    <h2 className="text-2xl sm:text-3xl font-black text-gray-900 leading-tight">Gestión de Clientes</h2>
                    <p className="text-gray-500 font-medium mt-1">
                        {portfolioTab === 'pool'
                            ? `Pool de Leads Libres (sin gestión por más de ${clientFollowupSettings.pool_reassignment_days} días)`
                            : portfolioTab === 'archived'
                                ? 'Clientes archivados, fuera de los indicadores de cartera'
                                : (canViewAll ? 'Administración total de la cartera' : 'Tu cartera de clientes asignada')}
                    </p>
                    {lastRefreshAt && (
                        <p className="text-xs text-gray-400 mt-2">Última actualización: {new Date(lastRefreshAt).toLocaleString()}</p>
                    )}
                </div>

                <div className="flex flex-wrap items-stretch gap-2 sm:gap-3 md:items-center md:justify-end">
                    {canViewAll && (
                        <div className="flex bg-gray-100 p-1 rounded-xl order-20 md:order-none">
                            <button
                                onClick={() => setViewMode('all')}
                                className={`px-4 py-2 text-xs font-bold rounded-lg transition-all ${viewMode === 'all' ? 'bg-white shadow text-gray-900' : 'text-gray-500 hover:text-gray-700'}`}
                            >
                                Todos
                            </button>
                            <button
                                onClick={() => setViewMode('mine')}
                                className={`px-4 py-2 text-xs font-bold rounded-lg transition-all ${viewMode === 'mine' ? 'bg-white shadow text-gray-900' : 'text-gray-500 hover:text-gray-700'}`}
                            >
                                Mis Clientes
                            </button>
                        </div>
                    )}

                    {hasPermission('IMPORT_CLIENTS') && (
                        <>
                            <input
                                type="file"
                                accept=".xlsx, .xls"
                                ref={csvInputRef}
                                onChange={handleFileUpload}
                                className="hidden"
                            />
                            <input
                                type="file"
                                accept=".xlsx, .xls"
                                ref={updateInputRef}
                                onChange={handleUpdateFileUpload}
                                className="hidden"
                            />
                            <button
                                onClick={downloadTemplate}
                                className="bg-green-50 text-green-700 px-4 py-4 rounded-2xl font-bold flex items-center justify-center hover:bg-green-100 transition-all text-sm order-30 md:order-none"
                                title="Descargar plantilla para crear clientes"
                            >
                                <FileText size={18} className="mr-2" />
                                Plantilla Crear
                            </button>
                            <button
                                onClick={() => csvInputRef.current?.click()}
                                disabled={importing}
                                className="bg-green-600 text-white px-4 py-4 rounded-2xl font-bold flex items-center justify-center hover:bg-green-700 shadow-lg shadow-green-100 transition-all text-sm disabled:opacity-50 order-30 md:order-none"
                                title="Importar clientes nuevos"
                            >
                                {importing ? (
                                    <div className="w-5 h-5 border-2 border-white border-t-transparent animate-spin rounded-full mr-2"></div>
                                ) : (
                                    <Upload size={18} className="mr-2" />
                                )}
                                {importing ? '...' : 'Importar Clientes'}
                            </button>
                            <button
                                onClick={downloadUpdateTemplate}
                                className="bg-amber-50 text-amber-700 px-4 py-4 rounded-2xl font-bold flex items-center justify-center hover:bg-amber-100 transition-all text-sm order-30 md:order-none"
                                title="Descargar plantilla para actualizar cartera"
                            >
                                <FileText size={18} className="mr-2" />
                                Plantilla Actualizar
                            </button>
                            <button
                                onClick={() => updateInputRef.current?.click()}
                                disabled={updatingClients}
                                className="bg-amber-600 text-white px-4 py-4 rounded-2xl font-bold flex items-center justify-center hover:bg-amber-700 shadow-lg shadow-amber-100 transition-all text-sm disabled:opacity-50 order-30 md:order-none"
                                title="Actualizar datos de clientes existentes"
                            >
                                {updatingClients ? (
                                    <div className="w-5 h-5 border-2 border-white border-t-transparent animate-spin rounded-full mr-2"></div>
                                ) : (
                                    <RefreshCw size={18} className="mr-2" />
                                )}
                                {updatingClients ? '...' : 'Actualizar Cartera'}
                            </button>
                        </>
                    )}

                    <button
                        onClick={exportClientsList}
                        disabled={exporting}
                        className="bg-white text-gray-700 px-4 py-4 rounded-2xl font-bold flex items-center justify-center border border-gray-200 hover:bg-gray-50 transition-all text-sm disabled:opacity-50 order-30 md:order-none"
                        title="Exportar todos los clientes del filtro actual"
                    >
                        <Download size={18} className="mr-2" />
                        {exporting ? 'Exportando...' : 'Exportar'}
                    </button>

                    {canManageClientCredit && (
                        <>
                            <input
                                type="file"
                                accept=".xlsx, .xls"
                                ref={creditDaysInputRef}
                                onChange={handleCreditDaysUpload}
                                className="hidden"
                            />
                            <button
                                onClick={downloadCreditDaysList}
                                disabled={exporting}
                                className="disabled:opacity-50 bg-sky-50 text-sky-700 px-4 py-4 rounded-2xl font-bold flex items-center justify-center hover:bg-sky-100 transition-all text-sm order-30 md:order-none"
                                title="Descargar listado de clientes con días de crédito"
                            >
                                <CheckCircle2 size={18} className="mr-2" />
                                Días Crédito
                            </button>
                            <button
                                onClick={() => creditDaysInputRef.current?.click()}
                                disabled={creditDaysImporting}
                                className="bg-sky-600 text-white px-4 py-4 rounded-2xl font-bold flex items-center justify-center hover:bg-sky-700 shadow-lg shadow-sky-100 transition-all text-sm disabled:opacity-50 order-30 md:order-none"
                                title="Importar días de crédito"
                            >
                                {creditDaysImporting ? (
                                    <div className="w-5 h-5 border-2 border-white border-t-transparent animate-spin rounded-full mr-2"></div>
                                ) : (
                                    <Upload size={18} className="mr-2" />
                                )}
                                {creditDaysImporting ? '...' : 'Importar Crédito'}
                            </button>
                        </>
                    )}

                    <div className="flex bg-gray-100/50 p-1 rounded-2xl border border-gray-100 order-20 self-stretch md:self-center md:order-none">
                        <button
                            onClick={() => setNeglectFilter('all')}
                            className={`flex-1 px-4 py-2 text-[10px] font-black uppercase tracking-widest rounded-xl transition-all md:flex-none ${neglectFilter === 'all' ? 'bg-white shadow text-gray-900' : 'text-gray-400 hover:text-gray-600'}`}
                        >
                            Todos
                        </button>
                        <button
                            onClick={() => setNeglectFilter('neglected')}
                            className={`flex-1 px-4 py-2 text-[10px] font-black uppercase tracking-widest rounded-xl transition-all flex items-center justify-center md:flex-none ${neglectFilter === 'neglected' ? 'bg-red-500 text-white shadow-lg shadow-red-200' : 'text-gray-400 hover:text-red-500'}`}
                        >
                            <AlertCircle size={12} className="mr-1.5" />
                            En Riesgo
                        </button>
                    </div>

                    <button
                        onClick={() => handleOpenModal()}
                        className="order-10 w-full bg-gray-900 text-white px-6 py-4 rounded-2xl font-bold flex items-center justify-center shadow-lg hover:bg-black active:scale-95 transition-all text-sm md:order-none md:w-auto"
                    >
                        <Plus size={18} className="mr-2" />
                        Nuevo Cliente
                    </button>
                    <button
                        onClick={fetchClients}
                        className="bg-white text-gray-700 px-4 py-4 rounded-2xl font-bold flex items-center justify-center border border-gray-200 hover:bg-gray-50 transition-all text-sm order-20 md:order-none"
                        title="Actualizar cartera"
                    >
                        <RefreshCw size={16} className="mr-2" />
                        Actualizar
                    </button>
                </div>
            </div>

            {canViewAll && duplicateGroups.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-3xl p-5 space-y-4">
                    <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2">
                        <div>
                            <h3 className="text-lg font-black text-amber-900">Duplicados detectados</h3>
                            <p className="text-sm text-amber-800">
                                Se detectaron {duplicateGroups.length} grupo(s) por coincidencia de nombre. La fusión conserva una ficha principal y mueve el historial.
                            </p>
                        </div>
                    </div>
                    <div className="space-y-3">
                        {duplicateGroups.slice(0, 8).map((group) => (
                            <div key={group.id} className="bg-white border border-amber-100 rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                                <div className="space-y-2 min-w-0 break-words">
                                    <p className="text-sm font-black text-gray-900">
                                        Principal: {group.primary.name}
                                        <span className="ml-2 text-xs font-bold text-gray-500">
                                            {group.primary.email || group.primary.phone || group.primary.address || 'sin datos extra'}
                                        </span>
                                    </p>
                                    <div className="space-y-1">
                                        {group.duplicates.map((duplicate) => (
                                            <p key={duplicate.id} className="text-xs text-gray-600">
                                                Duplicado: {duplicate.name} · {duplicate.email || duplicate.phone || duplicate.address || 'sin referencia'}
                                                {' · '}
                                                Coincide por: {(group.reasonsByClientId[duplicate.id] || []).map(formatDuplicateReasonLabel).join(', ')}
                                            </p>
                                        ))}
                                    </div>
                                </div>
                                {canMergeDuplicateGroups ? (
                                    <button
                                        onClick={() => handleMergeDuplicateGroup(group.id)}
                                        disabled={mergingDuplicateGroupId === group.id}
                                        className="bg-amber-500 text-white px-4 py-3 rounded-2xl font-bold hover:bg-amber-600 disabled:opacity-50 disabled:cursor-not-allowed"
                                    >
                                        {mergingDuplicateGroupId === group.id ? 'Fusionando...' : 'Fusionar Grupo'}
                                    </button>
                                ) : (
                                    <div className="rounded-2xl bg-amber-100 px-4 py-3 text-sm font-bold text-amber-900">
                                        Solo admin, jefe, facturador o tesorero pueden fusionar
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                </div>
            )}

            <div className="flex flex-col gap-4">
                <div className="flex items-center gap-2 overflow-x-auto no-scrollbar sm:flex-wrap sm:overflow-visible">
                    <button
                        onClick={() => setPortfolioTab('portfolio')}
                        className={`shrink-0 whitespace-nowrap px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider ${portfolioTab === 'portfolio' ? 'bg-indigo-600 text-white' : 'bg-white border border-gray-100 text-gray-500'}`}
                    >
                        Mis Clientes
                    </button>
                    <button
                        onClick={() => setPortfolioTab('pool')}
                        className={`shrink-0 whitespace-nowrap px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider ${portfolioTab === 'pool' ? 'bg-amber-500 text-white' : 'bg-white border border-gray-100 text-gray-500'}`}
                    >
                        Pool de Leads Libres
                    </button>
                    <button
                        onClick={() => setPortfolioTab('archived')}
                        className={`shrink-0 whitespace-nowrap px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider ${portfolioTab === 'archived' ? 'bg-slate-700 text-white' : 'bg-white border border-gray-100 text-gray-500'}`}
                    >
                        Archivados
                    </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[10px] uppercase tracking-widest text-gray-400 font-black">Ver:</span>
                    <button
                        onClick={() => setClientTypeFilter('all')}
                        className={`px-4 py-2 rounded-xl text-xs font-black ${clientTypeFilter === 'all' ? 'bg-gray-900 text-white' : 'bg-white border border-gray-100 text-gray-500'}`}
                    >
                        Todos
                    </button>
                    <button
                        onClick={() => setClientTypeFilter('active')}
                        className={`px-4 py-2 rounded-xl text-xs font-black ${clientTypeFilter === 'active' ? 'bg-emerald-600 text-white' : 'bg-white border border-gray-100 text-gray-500'}`}
                    >
                        Solo Clientes Activos
                    </button>
                    <button
                        onClick={() => setClientTypeFilter('prospect')}
                        className={`px-4 py-2 rounded-xl text-xs font-black ${clientTypeFilter === 'prospect' ? 'bg-amber-500 text-white' : 'bg-white border border-gray-100 text-gray-500'}`}
                    >
                        Solo Prospectos
                    </button>
                </div>
                {canViewAll && (
                    <div className="flex flex-wrap items-center gap-2 bg-white border border-gray-100 rounded-2xl p-3">
                        <span className="text-[10px] uppercase tracking-widest text-gray-400 font-black">Vendedor:</span>
                        <select
                            value={sellerFilter}
                            onChange={(e) => setSellerFilter(e.target.value)}
                            className="w-full sm:w-auto sm:min-w-[220px] px-3 py-2 rounded-xl bg-gray-50 border border-gray-200 text-base sm:text-sm font-bold text-gray-700"
                        >
                            <option value="all">Todos los vendedores</option>
                            <option value="__unassigned__">Sin asignar</option>
                            {sellerOptions.map((seller) => (
                                <option key={seller.id} value={seller.id}>
                                    {seller.full_name || seller.email}
                                </option>
                            ))}
                        </select>
                    </div>
                )}
                {portfolioTab === 'pool' && canReassignPoolLead && (
                    <div className="flex flex-wrap items-center gap-2 bg-amber-50 border border-amber-100 rounded-2xl p-3">
                        <span className="text-[10px] uppercase tracking-widest text-amber-700 font-black">Reasignar a:</span>
                        <select
                            value={poolAssigneeId}
                            onChange={(e) => setPoolAssigneeId(e.target.value)}
                            className="w-full sm:w-auto px-3 py-2 rounded-xl bg-white border border-amber-200 text-base sm:text-sm font-bold text-gray-700"
                        >
                            <option value="">Selecciona vendedor</option>
                            {sellerOptions.map((seller) => (
                                <option key={seller.id} value={seller.id}>
                                    {seller.full_name || seller.email}
                                </option>
                            ))}
                        </select>
                        <span className="text-xs text-amber-700 font-medium">Solo admin/jefe pueden ejecutar reasignación.</span>
                    </div>
                )}
            </div>

            {errorMessage && (
                <div className="p-4 rounded-2xl border border-red-100 bg-red-50 text-red-700 text-sm font-medium">
                    {errorMessage}
                </div>
            )}

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div className="bg-white p-4 rounded-2xl border border-gray-100">
                    <p className="text-[10px] uppercase tracking-widest text-gray-400 font-black">Clientes visibles</p>
                    <p className="text-2xl font-black text-gray-900 mt-1">{clientStats.total}</p>
                </div>
                <div className="bg-white p-4 rounded-2xl border border-gray-100">
                    <p className="text-[10px] uppercase tracking-widest text-gray-400 font-black">En riesgo</p>
                    <p className="text-2xl font-black text-amber-600 mt-1">{clientStats.inRisk}</p>
                </div>
                <div className="bg-white p-4 rounded-2xl border border-gray-100">
                    <p className="text-[10px] uppercase tracking-widest text-gray-400 font-black">Con GPS</p>
                    <p className="text-2xl font-black text-emerald-600 mt-1">{clientStats.withCoordinates}</p>
                </div>
                <div className="bg-white p-4 rounded-2xl border border-gray-100">
                    <p className="text-[10px] uppercase tracking-widest text-gray-400 font-black">Asignados a mí</p>
                    <p className="text-2xl font-black text-indigo-600 mt-1">{clientStats.mine}</p>
                </div>
            </div>

            <div className="relative max-w-3xl">
                <Search className="absolute left-6 top-1/2 -translate-y-1/2 text-gray-400" size={20} />
                <input
                    type="text"
                    placeholder="Buscar por nombre, RUT, dirección, comuna, email o teléfono..."
                    className="w-full pl-14 pr-6 py-4 bg-white border-none rounded-[2rem] shadow-sm ring-1 ring-gray-100 focus:ring-2 focus:ring-indigo-500 outline-none transition-all text-gray-700 font-medium placeholder:text-gray-400"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                />
            </div>

            {!canViewAll && search.trim().length >= 2 && (readonlySearchLoading || readonlySearchError || readonlySearchClients.length > 0) && (
                <section className="rounded-3xl border border-amber-200 bg-amber-50/70 p-5">
                    <div className="flex items-start gap-3">
                        <div className="mt-0.5 rounded-xl bg-amber-100 p-2 text-amber-700">
                            <LockKeyhole size={18} />
                        </div>
                        <div>
                            <h3 className="font-black text-amber-950">Coincidencias en otras carteras</h3>
                            <p className="mt-1 text-sm text-amber-800">
                                Estos clientes pertenecen a otro vendedor. Puedes consultar sus datos y responsable, pero no seleccionarlos ni modificarlos.
                            </p>
                        </div>
                    </div>

                    {readonlySearchLoading ? (
                        <p className="mt-4 text-sm font-medium text-amber-800">Buscando coincidencias...</p>
                    ) : readonlySearchError ? (
                        <p className="mt-4 text-sm font-medium text-red-700">{readonlySearchError}</p>
                    ) : (
                        <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                            {readonlySearchClients.map((client) => (
                                <article
                                    key={client.id}
                                    aria-disabled="true"
                                    className="cursor-not-allowed rounded-2xl border border-amber-200 bg-white/80 p-4 opacity-80 grayscale-[0.15]"
                                >
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="min-w-0">
                                            <h4 className="truncate font-black text-gray-800">{client.name}</h4>
                                            <p className="mt-1 text-xs font-bold uppercase tracking-wider text-gray-500">
                                                {normalizeRut(client.rut || '') || 'Sin RUT'}
                                            </p>
                                        </div>
                                        <LockKeyhole size={16} className="shrink-0 text-amber-600" aria-label="Solo lectura" />
                                    </div>
                                    <div className="mt-3 space-y-1.5 text-xs text-gray-600">
                                        {(client.address || client.comuna) && <p>{[client.address, client.office, client.comuna].filter(Boolean).join(', ')}</p>}
                                        {client.phone && <p>{client.phone}</p>}
                                        {client.email && <p className="truncate">{client.email}</p>}
                                    </div>
                                    <p className="mt-3 flex items-center gap-1.5 text-xs font-bold text-amber-800">
                                        <UserCircle2 size={14} />
                                        Vendedor: {client.seller_name || 'Sin vendedor asignado'}
                                    </p>
                                </article>
                            ))}
                        </div>
                    )}
                </section>
            )}

            {loading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="bg-white h-64 rounded-3xl sm:rounded-[2.5rem] animate-pulse"></div>
                    ))}
                </div>
            ) : displayedClients.length === 0 ? (
                <div className="flex flex-col items-center justify-center p-8 sm:p-20 bg-gray-50 rounded-3xl sm:rounded-[3rem] border-2 border-dashed border-gray-200">
                    <div className="bg-white p-6 rounded-full shadow-sm mb-4">
                        <Users size={48} className="text-gray-300" />
                    </div>
                    <h3 className="text-xl font-bold text-gray-900">No se encontraron clientes</h3>
                    <p className="text-gray-500 mt-2 text-center max-w-sm">
                        {search ? `No hay resultados para "${search}"` : 'Parece que aún no tienes clientes registrados o no tienes permisos para verlos.'}
                    </p>
                    {clientStats.total > 0 && displayedClients.length === 0 && (
                        <p className="text-indigo-600 font-bold mt-4 text-sm bg-indigo-50 px-4 py-2 rounded-full">
                            Hay {clientStats.total} cliente(s) que coinciden con los filtros, pero esta página quedó vacía. Vuelve a la primera página.
                        </p>
                    )}
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {displayedClients.map((client) => {
                        const isOwner = client.created_by === profile?.id;
                        const canEditClient = canEditAnyClient || isOwner;
                        const followupSeverity = getClientFollowupSeverity(client);
                        const showNeglectBadge = followupSeverity !== 'normal';
                        const collapsedDuplicates = duplicateCountByPrimaryId[client.id] || 0;

                        return (
                            <div key={client.id} className="bg-white rounded-3xl sm:rounded-[2.5rem] p-5 sm:p-8 border border-gray-100 shadow-sm hover:shadow-xl hover:-translate-y-1 transition-all duration-300 group flex flex-col justify-between sm:min-h-[340px]">
                                <div className="space-y-4 sm:space-y-6 cursor-pointer" onClick={() => setSelectedClient(client)}>
                                    <div className="flex justify-between items-start">
                                        <div className="relative">
                                            <div className="w-16 h-16 bg-gradient-to-br from-indigo-50 to-blue-50 rounded-2xl flex items-center justify-center text-indigo-600 shadow-inner">
                                                <Building2 size={28} />
                                            </div>
                                            {showNeglectBadge && (
                                                <div className={`absolute -top-2 -right-2 px-2 py-1 rounded-lg text-[8px] font-black text-white shadow-lg animate-pulse ${followupSeverity === 'critical' ? 'bg-red-600' : 'bg-amber-500'}`}>
                                                    {followupSeverity === 'critical' ? 'CRÍTICO' : 'RIESGO'}
                                                </div>
                                            )}
                                        </div>
                                        <div className="flex gap-2" onClick={(e) => e.stopPropagation()}>
                                            {canEditClient && (
                                                <button
                                                    onClick={() => handleOpenModal(client)}
                                                    className="p-3 text-gray-300 hover:text-indigo-500 hover:bg-indigo-50 rounded-xl transition-all md:opacity-0 md:group-hover:opacity-100"
                                                    title="Editar Cliente"
                                                >
                                                    <Pencil size={18} />
                                                </button>
                                            )}
                                            {(hasPermission('MANAGE_CLIENTS') || isOwner) && (
                                                <>
                                                    <button
                                                        onClick={() => handleDelete(client.id, client.name)}
                                                        className="p-3 text-gray-300 hover:text-red-500 hover:bg-red-50 rounded-xl transition-all md:opacity-0 md:group-hover:opacity-100"
                                                        title="Eliminar Cliente"
                                                    >
                                                        <Trash2 size={18} />
                                                    </button>
                                                </>
                                            )}
                                            {!hasPermission('MANAGE_CLIENTS') && !isOwner && canManageClientCredit && (
                                                <button
                                                    onClick={() => handleOpenModal(client, 'credit')}
                                                    className="p-3 text-gray-300 hover:text-sky-600 hover:bg-sky-50 rounded-xl transition-all md:opacity-0 md:group-hover:opacity-100"
                                                    title="Editar días de crédito"
                                                >
                                                    <CheckCircle2 size={18} />
                                                </button>
                                            )}
                                        </div>
                                    </div>

                                    <div>
                                        <h3 className="text-xl font-black text-gray-900 leading-tight mb-2 line-clamp-2 break-words">{client.name}</h3>
                                        <div className="flex items-center gap-2">
                                            <p className="text-xs font-bold text-gray-400 uppercase tracking-widest">{normalizeRut(client.rut || '') || 'SIN RUT'}</p>
                                        </div>
                                        {canViewAll && (
                                            <div className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-gray-500 bg-gray-50 px-2 py-1 rounded-lg">
                                                <UserCircle2 size={12} />
                                                {ownersById[client.created_by || ''] || client.pending_seller_email || 'Sin asignar'}
                                            </div>
                                        )}
                                        {collapsedDuplicates > 0 && (
                                            <div className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-amber-700 bg-amber-50 px-2 py-1 rounded-lg border border-amber-100">
                                                <Users size={12} />
                                                {collapsedDuplicates + 1} fichas detectadas, mostrando solo 1
                                            </div>
                                        )}
                                    </div>

                                    <div className="space-y-3">
                                        {(client.address || client.comuna) && (
                                            <div className="flex items-start text-xs text-gray-500 font-medium bg-gray-50 p-3 rounded-xl">
                                                <MapPin size={14} className="mr-2 mt-0.5 text-indigo-500 shrink-0" />
                                                <span className="line-clamp-2">{[client.address, client.office ? `Of: ${client.office}` : null, client.comuna].filter(Boolean).join(', ')}</span>
                                            </div>
                                        )}
                                        <div className="grid grid-cols-2 gap-2" onClick={(e) => e.stopPropagation()}>
                                            {client.phone && (
                                                <button
                                                    onClick={() => {
                                                        // Antes se registraba cada toque como llamada "contestada", aunque
                                                        // nadie respondiera, y eso sacaba al cliente de "en riesgo". Ahora se
                                                        // pide el resultado real, igual que desde la ficha del cliente.
                                                        window.location.href = `tel:${client.phone}`;
                                                        window.setTimeout(() => setCallOutcomeClient({ id: client.id, name: client.name }), 1500);
                                                    }}
                                                    className="flex items-center min-w-0 text-[10px] text-gray-500 font-bold bg-gray-50 px-3 py-3 sm:py-2 rounded-lg hover:bg-emerald-50 hover:text-emerald-600 transition-colors cursor-pointer w-full text-left"
                                                >
                                                    <Phone size={12} className="mr-2 text-emerald-500 shrink-0" />
                                                    <span className="truncate">{client.phone}</span>
                                                </button>
                                            )}
                                            {client.email && (
                                                <button
                                                    onClick={() => handleOpenEmailModal(client)}
                                                    className="flex items-center min-w-0 text-[10px] text-gray-500 font-bold bg-gray-50 px-3 py-3 sm:py-2 rounded-lg tooltip hover:bg-blue-50 hover:text-blue-600 transition-colors cursor-pointer w-full text-left"
                                                    title={`Enviar correo a ${client.email} `}
                                                >
                                                    <Mail size={12} className="mr-2 text-blue-500 shrink-0" />
                                                    <span className="truncate">{client.email}</span>
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                <div className="pt-4 sm:pt-6 mt-4 border-t border-gray-50 flex gap-2 sm:gap-3" onClick={(e) => e.stopPropagation()}>
                                    <button
                                        onClick={() => {
                                            const destination = hasClientCoordinates(client)
                                                ? `${client.lat},${client.lng}`
                                                : [client.address, client.comuna, 'Chile'].filter(Boolean).join(', ');
                                            window.open(`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}`, '_blank');
                                        }}
                                        className="p-4 bg-gray-50 text-gray-400 rounded-2xl hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                                        title="Ver en Mapa"
                                    >
                                        <MapPin size={20} />
                                    </button >
                                    <button
                                        onClick={(e) => {
                                            e.preventDefault();
                                            checkGPSConnection({ showAlert: true, timeoutMs: 10000, retries: 1, minAccuracyMeters: 500 })
                                                .then(async (position) => {
                                                    // Sin coordenadas validas no hay contra que medir: comparar con (0,0)
                                                    // daba miles de km y bloqueaba la visita con una alerta engañosa.
                                                    if (!hasClientCoordinates(client)) {
                                                        navigate(`/visit/${client.id}`);
                                                        return;
                                                    }
                                                    const userLat = position.coords.latitude;
                                                    const userLng = position.coords.longitude;
                                                    const dist = getDistanceFromLatLonInKm(userLat, userLng, Number(client.lat), Number(client.lng));

                                                    // User Request: Warn if > 2km, but allow if confirmed.
                                                    if (dist > 2.0) {
                                                        const proceed = await confirmAction(`⚠️ Estás fuera del rango permitido.\n\nDistancia: ${dist.toFixed(2)} km\nLímite: 2.0 km\n\n¿Deseas registrar la visita de todos modos?`);
                                                        if (proceed) {
                                                            navigate(`/visit/${client.id}`);
                                                        }
                                                    } else {
                                                        // Within 2km: Allowed seamlessly
                                                        navigate(`/visit/${client.id}`);
                                                    }
                                                })
                                                .catch((error) => {
                                                    console.error(error);
                                                });
                                        }}
                                        className="flex-1 bg-gray-900 text-white py-4 rounded-2xl text-xs font-bold flex items-center justify-center shadow-lg active:scale-95 transition-all group-hover:bg-indigo-600"
                                    >
                                        Registrar Visita
                                        <ChevronRight size={16} className="ml-2 opacity-50" />
                                    </button>
                                    <button
                                        onClick={() => navigate('/quotations', { state: { client: client } })}
                                        className="p-4 bg-indigo-50 text-indigo-600 rounded-2xl hover:bg-indigo-100 transition-colors"
                                        title="Crear Cotización"
                                    >
                                        <FileText size={20} />
                                    </button>
                                    {portfolioTab === 'pool' && canReassignPoolLead && (
                                        <button
                                            onClick={() => handleReassignLead(client.id, client.name)}
                                            className="p-4 bg-amber-50 text-amber-700 rounded-2xl hover:bg-amber-100 transition-colors"
                                            title="Reasignar lead"
                                        >
                                            <Users size={20} />
                                        </button>
                                    )}
                                </div >
                            </div>
                        )
                    })}
                </div >
            )
            }

            {!loading && clientStats.total > CLIENTS_PAGE_SIZE && (
                <div className="mt-8 flex flex-col items-center justify-between gap-4 rounded-3xl border border-gray-100 bg-white p-4 sm:p-6 shadow-sm sm:flex-row">
                    <p className="text-center sm:text-left text-xs font-bold uppercase tracking-widest text-gray-400">
                        Mostrando {displayedClients.length} de {clientStats.total} cliente(s). Página {currentPage} de {totalClientPages}.
                    </p>

                    <div className="flex items-center gap-3">
                        <button
                            type="button"
                            onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                            disabled={currentPage <= 1}
                            className="rounded-2xl border border-gray-200 px-5 py-3 text-xs font-black uppercase tracking-widest text-gray-600 transition-all hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-30"
                        >
                            Anterior
                        </button>
                        <span className="text-sm font-black text-gray-900">
                            {currentPage} / {totalClientPages}
                        </span>
                        <button
                            type="button"
                            onClick={() => setCurrentPage((page) => Math.min(totalClientPages, page + 1))}
                            disabled={currentPage >= totalClientPages}
                            className="rounded-2xl border border-gray-200 px-5 py-3 text-xs font-black uppercase tracking-widest text-gray-600 transition-all hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-30"
                        >
                            Siguiente
                        </button>
                    </div>
                </div>
            )}

            {/* Client Detail View Modal */}
            {
                selectedClient && (
                    <ClientDetailModal
                        client={selectedClient}
                        onClose={() => setSelectedClient(null)}
                        onEdit={() => {
                            setSelectedClient(null);
                            handleOpenModal(selectedClient, (canEditAnyClient || selectedClient.created_by === profile?.id) ? 'full' : 'credit');
                        }}
                        onEmail={() => {
                            const clientToEmail = selectedClient;
                            setSelectedClient(null);
                            handleOpenEmailModal(clientToEmail);
                        }}
                    />
                )
            }

            {callOutcomeClient && (
                <CallOutcomeModal
                    client={callOutcomeClient}
                    isOpen={Boolean(callOutcomeClient)}
                    onClose={() => setCallOutcomeClient(null)}
                    onSaved={() => {
                        void fetchClients();
                    }}
                />
            )}

            {/* Email Modal */}
            {
                isEmailModalOpen && (
                    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-black/60 backdrop-blur-sm">
                        <div className="bg-white w-full sm:max-w-2xl rounded-t-[2rem] sm:rounded-[2.5rem] shadow-2xl overflow-hidden animate-in zoom-in duration-300 max-h-[92dvh] overflow-y-auto overscroll-contain">
                            <div className="p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:p-8 md:p-10">
                                <div className="flex justify-between items-center gap-3 mb-6 sm:mb-8">
                                    <div className="min-w-0">
                                        <h3 className="text-xl sm:text-2xl font-black text-gray-900">Redactar Correo</h3>
                                        <p className="text-gray-400 font-bold text-sm">Enviando como {(profile as any)?.full_name}</p>
                                    </div>
                                    <button onClick={() => setIsEmailModalOpen(false)} className="p-2 bg-gray-50 rounded-full hover:bg-gray-100 transition-colors">
                                        <X size={20} className="text-gray-400" />
                                    </button>
                                </div>

                                <form onSubmit={handleSendGmail} className="space-y-5">
                                    <div className="space-y-1">
                                        <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">Para</label>
                                        <input
                                            type="email"
                                            disabled
                                            className="w-full p-4 bg-gray-100 text-gray-500 rounded-2xl font-medium outline-none cursor-not-allowed truncate"
                                            value={emailData.to}
                                        />
                                    </div>

                                    <div className="space-y-1">
                                        <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">CC / BCC (Opcional)</label>
                                        <input
                                            type="text"
                                            placeholder="correo@ejemplo.com, jefe@dental.cl"
                                            className="w-full p-4 bg-gray-50 focus:bg-white focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none"
                                            value={emailData.cc}
                                            onChange={e => setEmailData({ ...emailData, cc: e.target.value })}
                                        />
                                    </div>

                                    <div className="space-y-1">
                                        <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">Asunto</label>
                                        <input
                                            required
                                            type="text"
                                            className="w-full p-4 bg-gray-50 focus:bg-white focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-bold text-gray-900 outline-none"
                                            value={emailData.subject}
                                            onChange={e => setEmailData({ ...emailData, subject: e.target.value })}
                                        />
                                    </div>

                                    <div className="space-y-1">
                                        <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">Mensaje</label>
                                        <textarea
                                            required
                                            rows={8}
                                            className="w-full p-4 bg-gray-50 focus:bg-white focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none resize-none"
                                            value={emailData.message}
                                            onChange={e => setEmailData({ ...emailData, message: e.target.value })}
                                        />
                                    </div>

                                    <div className="flex flex-col sm:flex-row sm:items-center justify-between pt-4 gap-3 sm:gap-4">
                                        <input
                                            type="file"
                                            ref={fileInputRef}
                                            className="hidden"
                                            accept=".pdf,.doc,.docx,.jpg,.png"
                                            onChange={handleFileChange}
                                        />
                                        <button
                                            type="button"
                                            className={`flex items-center justify-center sm:justify-start space-x-2 transition-colors px-4 py-3 sm:py-2 rounded-xl border ${attachment ? 'bg-indigo-50 border-indigo-200 text-indigo-700' : 'border-gray-200 text-gray-500 hover:bg-gray-50'}`}
                                            onClick={() => fileInputRef.current?.click()}
                                        >
                                            <Paperclip size={18} />
                                            <span className="text-xs font-bold truncate max-w-[150px]">
                                                {attachment ? attachment.name : 'Adjuntar Archivo'}
                                            </span>
                                            {attachment && (
                                                <X
                                                    size={14}
                                                    className="ml-2 cursor-pointer hover:text-red-500"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        setAttachment(null);
                                                        if (fileInputRef.current) fileInputRef.current.value = '';
                                                    }}
                                                />
                                            )}
                                        </button>

                                        <button
                                            type="submit"
                                            disabled={sendingEmail}
                                            className="bg-indigo-600 text-white px-8 py-4 rounded-2xl font-black shadow-xl shadow-indigo-200 hover:bg-indigo-700 active:scale-95 transition-all disabled:opacity-50 flex items-center justify-center w-full sm:w-auto sm:min-w-[160px]"
                                        >
                                            {sendingEmail ? (
                                                <span className="animate-pulse">Enviando...</span>
                                            ) : (
                                                <>
                                                    <Send size={18} className="mr-2" />
                                                    Enviar Correo
                                                </>
                                            )}
                                        </button>
                                    </div>
                                </form>
                            </div>
                        </div>
                    </div>
                )
            }

            {/* Create/Edit Client Modal */}
            {
                isModalOpen && (
                    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-black/60 backdrop-blur-sm">
                        <div className="bg-white w-full sm:max-w-4xl rounded-t-[2rem] sm:rounded-[3rem] shadow-2xl overflow-hidden animate-in zoom-in duration-300 max-h-[92dvh] sm:max-h-[90vh] overflow-y-auto overscroll-contain">
                            <div className="flex flex-col md:flex-row h-full">
                                <div className="hidden md:block w-1/3 bg-gray-100 relative min-h-[400px]">
                                    <Map
                                        defaultCenter={manualLocation || SANTIAGO_CENTER}
                                        defaultZoom={11}
                                        mapId="DEMO_MAP_ID"
                                        className="w-full h-full absolute inset-0"
                                        onClick={(ev) => {
                                            if (ev.detail.latLng) {
                                                setManualLocation({ lat: ev.detail.latLng.lat, lng: ev.detail.latLng.lng });
                                            }
                                        }}
                                    >
                                        {manualLocation && (
                                            <AdvancedMarker position={manualLocation}>
                                                <Pin background={'#4f46e5'} borderColor={'#312e81'} glyphColor={'#fff'} />
                                            </AdvancedMarker>
                                        )}
                                        <MapHandler place={manualLocation} />
                                    </Map>
                                    <div className="absolute bottom-6 left-6 right-6 bg-white/90 backdrop-blur p-4 rounded-2xl shadow-lg border border-white/50">
                                        <p className="text-[10px] font-black uppercase text-indigo-600 mb-1">Geolocalización</p>
                                        <p className="text-xs text-gray-600 font-medium">Pincha en el mapa para ajustar la ubicación exacta.</p>
                                    </div>
                                </div>
                                <div className="flex-1 min-w-0 p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:p-8 md:p-12">
                                    <div className="flex justify-between items-center gap-3 mb-6 sm:mb-8">
                                        <div className="min-w-0">
                                            <h3 className="text-xl sm:text-2xl font-black text-gray-900">
                                                {isEditing ? (editScope === 'credit' ? 'Editar Días de Crédito' : 'Editar Cliente') : 'Nuevo Cliente'}
                                            </h3>
                                            <p className="text-gray-400 font-bold text-sm">
                                                {isEditing
                                                    ? (editScope === 'credit' ? 'Actualiza solo la condición de crédito del cliente' : 'Actualiza los datos del cliente')
                                                    : 'Ingresa los datos fiscales y de contacto'}
                                            </p>
                                        </div>
                                        <button onClick={() => setIsModalOpen(false)} className="p-2 bg-gray-50 rounded-full hover:bg-gray-100 transition-colors">
                                            <X size={20} className="text-gray-400" />
                                        </button>
                                    </div>
                                    <form onSubmit={handleSaveClient} className="space-y-5">
                                        <fieldset disabled={Boolean(isEditing && editScope === 'credit')} className="space-y-5 disabled:opacity-60">
                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                                                <div className="space-y-2">
                                                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">RUT Empresa <span className="text-red-500">*</span></label>
                                                    <input
                                                        required
                                                        type="text"
                                                        placeholder="76.xxx.xxx-k"
                                                        className="w-full p-4 bg-gray-50 border-transparent focus:bg-white focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-bold text-gray-700 outline-none"
                                                        value={clientForm.rut}
                                                        onChange={e => {
                                                            const val = e.target.value;
                                                            setClientForm({ ...clientForm, rut: val })
                                                        }}
                                                        onBlur={() => {
                                                            setClientForm(prev => ({ ...prev, rut: normalizeRut(prev.rut) }))
                                                        }}
                                                    />
                                                </div>
                                                <div className="space-y-2">
                                                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Razón Social <span className="text-red-500">*</span></label>
                                                    <input
                                                        required
                                                        type="text"
                                                        placeholder="Nombre de la clínica..."
                                                        className="w-full p-4 bg-gray-50 border-transparent focus:bg-white focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-bold text-gray-700 outline-none"
                                                        value={clientForm.name}
                                                        onChange={e => setClientForm({ ...clientForm, name: e.target.value })}
                                                    />
                                                </div>
                                            </div>
                                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
                                                <div className="sm:col-span-2 space-y-2">
                                                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Dirección Comercial <span className="text-red-500">*</span></label>
                                                    <div className="relative">
                                                        <input
                                                            ref={inputRef}
                                                            required
                                                            type="text"
                                                            placeholder="Escribe una dirección y selecciónala desde Google Maps"
                                                            className="w-full p-4 bg-gray-50 border-transparent focus:bg-white focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none"
                                                            value={clientForm.address}
                                                            onChange={e => setClientForm({ ...clientForm, address: e.target.value, addressVerified: false })}
                                                            onKeyDown={e => {
                                                                // Enter picks the highlighted suggestion; don't let it submit the form.
                                                                if (e.key === 'Enter') e.preventDefault();
                                                            }}
                                                        />
                                                    </div>
                                                    {clientForm.addressVerified ? (
                                                        <p className="ml-1 text-xs font-bold text-emerald-600">✓ Dirección verificada en Google Maps</p>
                                                    ) : clientForm.address.trim() ? (
                                                        <p className="ml-1 text-xs font-bold text-amber-600">Selecciona una dirección de la lista de sugerencias</p>
                                                    ) : null}
                                                </div>
                                                <div className="space-y-2">
                                                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Información adicional</label>
                                                    <input
                                                        type="text"
                                                        placeholder="Ej: Of 402, Torre B, Edificio Costanera"
                                                        className="w-full p-4 bg-gray-50 border-transparent focus:bg-white focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none"
                                                        value={clientForm.office}
                                                        onChange={e => setClientForm({ ...clientForm, office: e.target.value })}
                                                    />
                                                </div>
                                            </div>
                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                                                <div className="space-y-2">
                                                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Teléfono <span className="text-red-500">*</span></label>
                                                    <input
                                                        required
                                                        type="tel"
                                                        placeholder="+56 9..."
                                                        className="w-full p-4 bg-gray-50 border-transparent focus:bg-white focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none"
                                                        value={clientForm.phone}
                                                        onChange={e => setClientForm({ ...clientForm, phone: e.target.value })}
                                                    />
                                                </div>
                                                <div className="space-y-2">
                                                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Email Contacto <span className="text-red-500">*</span></label>
                                                    <input
                                                        required
                                                        type="email"
                                                        placeholder="contacto@clinica.cl"
                                                        className="w-full p-4 bg-gray-50 border-transparent focus:bg-white focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none"
                                                        value={clientForm.email}
                                                        onChange={e => setClientForm({ ...clientForm, email: e.target.value })}
                                                    />
                                                </div>
                                            </div>

                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                                                <div className="space-y-2">
                                                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Giro <span className="text-red-500">*</span></label>
                                                    <input
                                                        required
                                                        type="text"
                                                        placeholder="Ej: Clínica Dental, Insumos..."
                                                        className="w-full p-4 bg-gray-50 border-transparent focus:bg-white focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none"
                                                        value={clientForm.giro}
                                                        onChange={e => setClientForm({ ...clientForm, giro: e.target.value })}
                                                    />
                                                </div>
                                                <div className="space-y-2">
                                                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Comuna</label>
                                                    <input
                                                        type="text"
                                                        placeholder="Ej: San Miguel"
                                                        className="w-full p-4 bg-gray-50 border-transparent focus:bg-white focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none"
                                                        value={clientForm.comuna}
                                                        onChange={e => setClientForm({ ...clientForm, comuna: e.target.value })}
                                                    />
                                                </div>
                                            </div>

                                            {show3DentalClientFields && (
                                                <div className="rounded-3xl border border-indigo-100 bg-indigo-50/60 p-5 space-y-5">
                                                    <div>
                                                        <p className="text-xs font-black text-indigo-700 uppercase tracking-[0.25em]">Ficha Clínica 3Dental</p>
                                                        <p className="mt-1 text-sm font-medium text-indigo-900">Información técnica relevante para seguimiento comercial y soporte clínico.</p>
                                                    </div>
                                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                                                        <div className="space-y-2">
                                                            <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Especialidad</label>
                                                            <input
                                                                type="text"
                                                                placeholder="Ej: Ortodoncia, Implantología"
                                                                className="w-full p-4 bg-white border border-indigo-100 focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none"
                                                                value={clientForm.doctorSpecialty}
                                                                onChange={e => setClientForm({ ...clientForm, doctorSpecialty: e.target.value })}
                                                            />
                                                        </div>
                                                        <div className="space-y-2">
                                                            <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Escáner</label>
                                                            <input
                                                                type="text"
                                                                placeholder="Ej: Medit i700, TRIOS 5"
                                                                className="w-full p-4 bg-white border border-indigo-100 focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none"
                                                                value={clientForm.scannerType}
                                                                onChange={e => setClientForm({ ...clientForm, scannerType: e.target.value })}
                                                            />
                                                        </div>
                                                        <div className="space-y-2">
                                                            <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Impresora</label>
                                                            <input
                                                                type="text"
                                                                placeholder="Ej: Formlabs Form 4B"
                                                                className="w-full p-4 bg-white border border-indigo-100 focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none"
                                                                value={clientForm.printerType}
                                                                onChange={e => setClientForm({ ...clientForm, printerType: e.target.value })}
                                                            />
                                                        </div>
                                                        <div className="space-y-2">
                                                            <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Implantes que usa</label>
                                                            <input
                                                                type="text"
                                                                placeholder="Ej: Straumann, Neodent, Megagen"
                                                                className="w-full p-4 bg-white border border-indigo-100 focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none"
                                                                value={clientForm.implantSystems}
                                                                onChange={e => setClientForm({ ...clientForm, implantSystems: e.target.value })}
                                                            />
                                                        </div>
                                                        <div className="space-y-2 md:col-span-2">
                                                            <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Laboratorio con el que trabaja</label>
                                                            <input
                                                                type="text"
                                                                placeholder="Ej: Laboratorio Dental XYZ"
                                                                className="w-full p-4 bg-white border border-indigo-100 focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none"
                                                                value={clientForm.laboratoryPartner}
                                                                onChange={e => setClientForm({ ...clientForm, laboratoryPartner: e.target.value })}
                                                            />
                                                        </div>
                                                    </div>
                                                </div>
                                            )}

                                            {canAssignClientOwner && (
                                                <div className="space-y-2">
                                                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Vendedor Asignado <span className="text-red-500">*</span></label>
                                                    <select
                                                        required
                                                        className="w-full p-4 bg-gray-50 border-transparent focus:bg-white focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none"
                                                        value={clientForm.assignedSellerId}
                                                        onChange={e => setClientForm({ ...clientForm, assignedSellerId: e.target.value })}
                                                    >
                                                        <option value="">Selecciona vendedor</option>
                                                        {sellerOptions.map((seller) => (
                                                            <option key={seller.id} value={seller.id}>
                                                                {seller.full_name || seller.email}
                                                            </option>
                                                        ))}
                                                        {clientForm.assignedSellerId && !sellerOptions.some((s) => s.id === clientForm.assignedSellerId) && (
                                                            <option value={clientForm.assignedSellerId}>
                                                                {ownersById[clientForm.assignedSellerId] || 'Vendedor actual'}
                                                            </option>
                                                        )}
                                                    </select>
                                                </div>
                                            )}

                                            {canManageDiscountPolicy && editScope === 'full' && (
                                                <div className="rounded-2xl border border-amber-100 bg-amber-50 px-4 py-4">
                                                    <label className="flex items-start gap-3 cursor-pointer">
                                                        <input
                                                            type="checkbox"
                                                            checked={!clientForm.requiresDiscountApproval}
                                                            onChange={(e) => setClientForm({ ...clientForm, requiresDiscountApproval: !e.target.checked })}
                                                            className="mt-1 h-5 w-5 rounded border-amber-300 text-amber-600 focus:ring-amber-400"
                                                        />
                                                        <div>
                                                            <p className="text-sm font-black text-amber-900">Exento de aprobación de descuentos</p>
                                                            <p className="mt-1 text-xs font-medium text-amber-800">
                                                                Por defecto todos los clientes requieren aprobación. Marca esta casilla solo cuando quieras que este cliente pueda operar sin pedir aprobación adicional por descuentos.
                                                            </p>
                                                        </div>
                                                    </label>
                                                </div>
                                            )}

                                            <div className="space-y-2">
                                                <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Notas Internas <span className="text-gray-300 font-normal lowercase tracking-normal">(opcional)</span></label>
                                                <textarea
                                                    rows={3}
                                                    placeholder="Horarios, contacto de adquisiciones, preferencias..."
                                                    className="w-full p-4 bg-gray-50 border-transparent focus:bg-white focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none resize-none"
                                                    value={clientForm.notes}
                                                    onChange={e => setClientForm({ ...clientForm, notes: e.target.value })}
                                                />
                                            </div>
                                        </fieldset>

                                        {isEditing && canManageClientCredit && (
                                            <div className="space-y-2">
                                                <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Días de Crédito</label>
                                                <input
                                                    type="number"
                                                    min="0"
                                                    step="1"
                                                    className="w-full p-4 bg-gray-50 border-transparent focus:bg-white focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none"
                                                    value={clientForm.creditDays}
                                                    onChange={e => setClientForm({ ...clientForm, creditDays: Math.max(0, Math.trunc(Number(e.target.value || 0))) })}
                                                />
                                                <p className="text-xs text-gray-400 font-medium ml-1">Admin, jefe y facturador pueden modificar el crédito del cliente.</p>
                                            </div>
                                        )}

                                        {!isEditing && (
                                            <div className="rounded-2xl border border-sky-100 bg-sky-50 px-4 py-3 text-sm font-medium text-sky-800">
                                                Todo cliente nuevo se crea sin crédito. Si corresponde, admin, jefe o facturador pueden asignarlo después.
                                            </div>
                                        )}

                                        {isEditing && !canManageClientCredit && (
                                            <div className="rounded-2xl border border-gray-100 bg-gray-50 px-4 py-3">
                                                <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Días de Crédito</p>
                                                <p className="mt-1 text-sm font-bold text-gray-700">{clientForm.creditDays || 0} días</p>
                                            </div>
                                        )}

                                        <div className="pt-6 flex flex-col-reverse gap-3 sm:flex-row sm:gap-4">
                                            <button
                                                type="button"
                                                onClick={() => setIsModalOpen(false)}
                                                className="flex-1 py-4 font-bold text-gray-400 hover:text-gray-600 transition-colors"
                                            >
                                                Cancelar
                                            </button>
                                            <button
                                                type="submit"
                                                disabled={submitting}
                                                className="flex-1 bg-indigo-600 text-white py-4 rounded-2xl font-black shadow-xl shadow-indigo-200 hover:bg-indigo-700 active:scale-95 transition-all disabled:opacity-50 flex items-center justify-center"
                                            >
                                                {submitting ? (
                                                    <span className="animate-pulse">Guardando...</span>
                                                ) : (
                                                    <>
                                                        <CheckCircle2 size={20} className="mr-2" />
                                                        {isEditing ? (editScope === 'credit' ? 'Actualizar Crédito' : 'Actualizar Cliente') : 'Registrar Cliente'}
                                                    </>
                                                )}
                                            </button>
                                        </div>
                                    </form>
                                </div>
                            </div>
                        </div>
                    </div>
                )
            }
        </div >
    );
};


const Clients = () => {
    return (
        <APIProvider apiKey={GOOGLE_MAPS_API_KEY} libraries={['places']}>
            <ClientsContent />
        </APIProvider>
    );
};

export default Clients;
