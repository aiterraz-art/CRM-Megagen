import { ChangeEvent, useEffect, useMemo, useRef, useState } from 'react';
import { loadXlsx } from '../utils/lazyLibs';
import { Upload, Download, DollarSign, Paperclip, Eye } from 'lucide-react';
import { supabase } from '../services/supabase';
import { useUser } from '../contexts/UserContext';
import { CollectionUploadRejected, parseCollectionsImportFile, uploadCollectionsSnapshot } from '../utils/collectionsImport';
import { sendCollectionPaymentEmail } from '../utils/collectionPaymentEmail';
import { convertHeicToJpeg, isHeicLikeFile, materializeBrowserFile } from '../utils/heic';
import ClientFormModal from '../components/modals/ClientFormModal';
import ShowMoreButton from '../components/ShowMoreButton';
import CollectionClientDetailModal from '../components/modals/CollectionClientDetailModal';
import {
    buildCollectionsDebtSnapshotFromRows,
    fetchCollectionsCrmCommercialSnapshotByRut,
    normalizeCollectionsRut,
    type CollectionsCrmCommercialSnapshot,
    type CollectionsDebtSnapshot,
} from '../utils/collectionsLinking';
import { Database } from '../types/supabase';
import { ID_FILTER_CHUNK_SIZE, chunkArray } from '../utils/chunk';

import { notify, confirmAction } from '../utils/feedback';
type Client = Database['public']['Tables']['clients']['Row'];
type CollectionProofRecord = {
    id: string;
    collection_id: string;
    storage_path: string;
    file_name: string;
    mime_type: string | null;
    uploaded_at: string | null;
    uploaded_by: string | null;
};

const PAYMENT_PROOFS_BUCKET = 'payment-proofs';

/**
 * Tope de filas que se traen al navegador.
 *
 * Los totales de la pantalla se calculan sobre lo cargado, de modo que alcanzar este tope
 * no solo recorta la lista: falsea las cifras. Por eso se avisa de forma visible en lugar
 * de dejar que el numero quede mal en silencio.
 */
const COLLECTIONS_ROW_LIMIT = 5000;
// Filas del historial de pagos que se dibujan por tramo.
const PAID_LIST_STEP = 100;
const MAX_COLLECTION_PROOF_BYTES = 20 * 1024 * 1024;
const ALLOWED_COLLECTION_PROOF_TYPES = new Set([
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/jpg',
    'image/heic',
    'image/heif'
]);

const normalizeRut = normalizeCollectionsRut;

const formatShortDate = (value: string | null | undefined) => {
    if (!value) return '-';
    const raw = String(value).trim();
    const datePart = raw.includes('T') ? raw.split('T')[0] : raw.split(' ')[0];
    const match = datePart.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (match) {
        return `${match[3]}/${match[2]}/${match[1]}`;
    }

    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) return raw;
    const day = `${parsed.getDate()}`.padStart(2, '0');
    const month = `${parsed.getMonth() + 1}`.padStart(2, '0');
    const year = parsed.getFullYear();
    return `${day}/${month}/${year}`;
};

const sanitizeFileName = (value: string) =>
    value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9._-]+/g, '_');

const normalizeSearchText = (value: string | null | undefined) =>
    String(value || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();

const toComparableTime = (value: string | null | undefined) => {
    if (!value) return 0;
    const parsed = new Date(value).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
};

const compareValues = (left: string | number, right: string | number, direction: 'asc' | 'desc') => {
    let comparison = 0;

    if (typeof left === 'number' && typeof right === 'number') {
        comparison = left - right;
    } else {
        comparison = String(left).localeCompare(String(right), 'es', { sensitivity: 'base', numeric: true });
    }

    return direction === 'asc' ? comparison : comparison * -1;
};

const Collections = () => {
    const { profile, hasPermission } = useUser();
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const proofInputRef = useRef<HTMLInputElement | null>(null);

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [uploading, setUploading] = useState(false);

    const [allRows, setAllRows] = useState<any[]>([]);
    const [truncated, setTruncated] = useState(false);
    const [allPaidRows, setAllPaidRows] = useState<any[]>([]);
    const [allSummary, setAllSummary] = useState<any[]>([]);
    const [activeBatch, setActiveBatch] = useState<any>(null);
    const [rejectedRows, setRejectedRows] = useState<CollectionUploadRejected[]>([]);
    const [sellerOptions, setSellerOptions] = useState<any[]>([]);
    const [collectionProofsMap, setCollectionProofsMap] = useState<Record<string, CollectionProofRecord[]>>({});

    const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
    const [sellerAssignments, setSellerAssignments] = useState<Record<string, string>>({});
    const [savingCommentId, setSavingCommentId] = useState<string | null>(null);
    const [assigningSellerId, setAssigningSellerId] = useState<string | null>(null);
    const [proofUploadingId, setProofUploadingId] = useState<string | null>(null);
    const [proofOpeningId, setProofOpeningId] = useState<string | null>(null);
    const [sellerFilter, setSellerFilter] = useState<string>('all');
    const [searchQuery, setSearchQuery] = useState('');
    const [searchScope, setSearchScope] = useState<'all' | 'client' | 'invoice'>('all');
    const [activeStatusFilter, setActiveStatusFilter] = useState<string>('all');
    const [agingFilter, setAgingFilter] = useState<'all' | 'overdue' | 'upcoming' | 'critical_30' | 'critical_90'>('all');
    const [commentFilter, setCommentFilter] = useState<'all' | 'with_comment' | 'without_comment'>('all');
    const [proofFilter, setProofFilter] = useState<'all' | 'with_proof' | 'without_proof'>('all');
    const [activeSortField, setActiveSortField] = useState<'outstanding_amount' | 'amount' | 'due_date' | 'aging_days' | 'client_name' | 'document_number'>('outstanding_amount');
    const [activeSortDirection, setActiveSortDirection] = useState<'asc' | 'desc'>('desc');
    const [paidSortField, setPaidSortField] = useState<'amount' | 'paid_detected_at' | 'due_date' | 'client_name' | 'document_number'>('paid_detected_at');
    const [paidSortDirection, setPaidSortDirection] = useState<'asc' | 'desc'>('desc');
    const [existingClientRutSet, setExistingClientRutSet] = useState<Set<string>>(new Set());
    const [clientCreationContext, setClientCreationContext] = useState<{ row: any; sellerId: string } | null>(null);
    const [proofTargetRow, setProofTargetRow] = useState<any | null>(null);
    const [proofViewerRow, setProofViewerRow] = useState<any | null>(null);
    const [selectedClientSummary, setSelectedClientSummary] = useState<any | null>(null);
    const [clientDetailLoading, setClientDetailLoading] = useState(false);
    const [clientDetailError, setClientDetailError] = useState<string | null>(null);
    const [clientDetailDebtSnapshot, setClientDetailDebtSnapshot] = useState<CollectionsDebtSnapshot | null>(null);
    const [clientDetailCrmSnapshot, setClientDetailCrmSnapshot] = useState<CollectionsCrmCommercialSnapshot | null>(null);

    // Sin VIEW_ALL_COLLECTIONS solo se ven las cobranzas propias.
    const isSeller = !hasPermission('VIEW_ALL_COLLECTIONS');
    const canManageCollections = hasPermission('MANAGE_COLLECTIONS');
    const canManageClientOwnership = hasPermission('ASSIGN_CLIENTS');
    const canUpload = canManageCollections;
    const canDownloadTemplate = canManageCollections;
    const canEditComment = hasPermission('COMMENT_COLLECTIONS');
    const canAssignSeller = canManageCollections && canManageClientOwnership;
    const canFilterBySeller = hasPermission('VIEW_ALL_COLLECTIONS');

    const normalizeEmail = (value: string | null | undefined) => (value || '').trim().toLowerCase();

    const rows = useMemo(() => {
        if (!isSeller) return allRows;
        const myEmail = normalizeEmail(profile?.email);
        const myId = profile?.id;
        return allRows.filter((row) => {
            const sellerId = row.seller_id || null;
            const sellerEmail = normalizeEmail(row.seller_email);
            return (myId && sellerId === myId) || (myEmail && sellerEmail === myEmail);
        });
    }, [allRows, isSeller, profile?.email, profile?.id]);

    const summary = useMemo(() => {
        if (!isSeller) return allSummary;
        const myEmail = normalizeEmail(profile?.email);
        const myId = profile?.id;
        return allSummary.filter((item) => {
            const sellerId = item.seller_id || null;
            const sellerEmail = normalizeEmail(item.seller_email);
            return (myId && sellerId === myId) || (myEmail && sellerEmail === myEmail);
        });
    }, [allSummary, isSeller, profile?.email, profile?.id]);

    const paidRows = useMemo(() => {
        if (!isSeller) return allPaidRows;
        const myEmail = normalizeEmail(profile?.email);
        const myId = profile?.id;
        return allPaidRows.filter((row) => {
            const sellerId = row.seller_id || null;
            const sellerEmail = normalizeEmail(row.seller_email);
            return (myId && sellerId === myId) || (myEmail && sellerEmail === myEmail);
        });
    }, [allPaidRows, isSeller, profile?.email, profile?.id]);

    const filteredRows = useMemo(() => {
        const normalizedQuery = normalizeSearchText(searchQuery);
        const base = !canFilterBySeller || sellerFilter === 'all'
            ? rows
            : sellerFilter === '__unassigned__'
                ? rows.filter((row) => !row.seller_id && !normalizeEmail(row.seller_email))
                : rows.filter((row) => row.seller_id === sellerFilter);

        const filtered = base.filter((row) => {
            const clientHaystack = normalizeSearchText([row.client_name, row.client_rut].filter(Boolean).join(' '));
            const invoiceHaystack = normalizeSearchText([row.document_number, row.status].filter(Boolean).join(' '));
            const genericHaystack = normalizeSearchText([
                row.client_name,
                row.client_rut,
                row.document_number,
                row.status,
                row.seller_name,
                row.seller_email,
                row.seller_comment
            ].filter(Boolean).join(' '));

            if (normalizedQuery) {
                if (searchScope === 'client' && !clientHaystack.includes(normalizedQuery)) return false;
                if (searchScope === 'invoice' && !invoiceHaystack.includes(normalizedQuery)) return false;
                if (searchScope === 'all' && !genericHaystack.includes(normalizedQuery)) return false;
            }

            if (activeStatusFilter !== 'all' && String(row.status || '') !== activeStatusFilter) return false;

            const agingDays = Number(row.aging_days || 0);
            if (agingFilter === 'overdue' && agingDays <= 0) return false;
            if (agingFilter === 'upcoming' && agingDays > 0) return false;
            if (agingFilter === 'critical_30' && agingDays < 30) return false;
            if (agingFilter === 'critical_90' && agingDays < 90) return false;

            const hasComment = Boolean(String(row.seller_comment || '').trim());
            if (commentFilter === 'with_comment' && !hasComment) return false;
            if (commentFilter === 'without_comment' && hasComment) return false;

            const hasProof = Boolean(row.payment_proof_path);
            if (proofFilter === 'with_proof' && !hasProof) return false;
            if (proofFilter === 'without_proof' && hasProof) return false;

            return true;
        });

        return [...filtered].sort((a, b) => {
            switch (activeSortField) {
                case 'amount':
                    return compareValues(Number(a.amount || 0), Number(b.amount || 0), activeSortDirection);
                case 'due_date':
                    return compareValues(toComparableTime(a.due_date), toComparableTime(b.due_date), activeSortDirection);
                case 'aging_days':
                    return compareValues(Number(a.aging_days || 0), Number(b.aging_days || 0), activeSortDirection);
                case 'client_name':
                    return compareValues(String(a.client_name || ''), String(b.client_name || ''), activeSortDirection);
                case 'document_number':
                    return compareValues(String(a.document_number || ''), String(b.document_number || ''), activeSortDirection);
                case 'outstanding_amount':
                default:
                    return compareValues(Number(a.outstanding_amount || a.amount || 0), Number(b.outstanding_amount || b.amount || 0), activeSortDirection);
            }
        });
    }, [
        rows,
        canFilterBySeller,
        sellerFilter,
        searchQuery,
        searchScope,
        activeStatusFilter,
        agingFilter,
        commentFilter,
        proofFilter,
        activeSortField,
        activeSortDirection
    ]);

    const filteredPaidRows = useMemo(() => {
        const normalizedQuery = normalizeSearchText(searchQuery);
        const base = !canFilterBySeller || sellerFilter === 'all'
            ? paidRows
            : sellerFilter === '__unassigned__'
                ? paidRows.filter((row) => !row.seller_id && !normalizeEmail(row.seller_email))
                : paidRows.filter((row) => row.seller_id === sellerFilter);

        const filtered = base.filter((row) => {
            if (!normalizedQuery) return true;

            const clientHaystack = normalizeSearchText([row.client_name, row.client_rut].filter(Boolean).join(' '));
            const invoiceHaystack = normalizeSearchText([row.document_number].filter(Boolean).join(' '));
            const genericHaystack = normalizeSearchText([
                row.client_name,
                row.client_rut,
                row.document_number,
                row.seller_name,
                row.seller_email,
                row.seller_comment
            ].filter(Boolean).join(' '));

            if (searchScope === 'client') return clientHaystack.includes(normalizedQuery);
            if (searchScope === 'invoice') return invoiceHaystack.includes(normalizedQuery);
            return genericHaystack.includes(normalizedQuery);
        });

        return [...filtered].sort((a, b) => {
            switch (paidSortField) {
                case 'due_date':
                    return compareValues(toComparableTime(a.due_date), toComparableTime(b.due_date), paidSortDirection);
                case 'client_name':
                    return compareValues(String(a.client_name || ''), String(b.client_name || ''), paidSortDirection);
                case 'document_number':
                    return compareValues(String(a.document_number || ''), String(b.document_number || ''), paidSortDirection);
                case 'amount':
                    return compareValues(Number(a.amount || 0), Number(b.amount || 0), paidSortDirection);
                case 'paid_detected_at':
                default:
                    return compareValues(toComparableTime(a.paid_detected_at), toComparableTime(b.paid_detected_at), paidSortDirection);
            }
        });
    }, [paidRows, canFilterBySeller, sellerFilter, searchQuery, searchScope, paidSortField, paidSortDirection]);

    // El historial de pagos se dibuja por tramos (ver ShowMoreButton); al cambiar la busqueda,
    // el vendedor o el orden se vuelve al primer tramo, antes de dibujar.
    const [paidVisibleCount, setPaidVisibleCount] = useState(PAID_LIST_STEP);
    const paidListKey = [sellerFilter, searchQuery, searchScope, paidSortField, paidSortDirection].join('|');
    const [paidListKeySeen, setPaidListKeySeen] = useState(paidListKey);
    if (paidListKeySeen !== paidListKey) {
        setPaidListKeySeen(paidListKey);
        setPaidVisibleCount(PAID_LIST_STEP);
    }
    const visiblePaidRows = useMemo(() => filteredPaidRows.slice(0, paidVisibleCount), [filteredPaidRows, paidVisibleCount]);

    const filteredSummary = useMemo(() => {
        const base = !canFilterBySeller || sellerFilter === 'all'
            ? summary
            : sellerFilter === '__unassigned__'
                ? summary.filter((item) => !item.seller_id && !normalizeEmail(item.seller_email))
                : summary.filter((item) => item.seller_id === sellerFilter);

        return [...base].sort((a, b) => Number(b.outstanding_total || 0) - Number(a.outstanding_total || 0));
    }, [summary, canFilterBySeller, sellerFilter]);

    const filteredClientSummary = useMemo(() => {
        const grouped = new Map<string, {
            key: string;
            client_name: string;
            client_rut: string;
            seller_id: string | null;
            seller_name: string;
            seller_email: string;
            documents: number;
            outstanding_total: number;
            overdue_total: number;
            max_aging_days: number;
            latest_due_date: string | null;
        }>();

        filteredRows.forEach((row) => {
            const sellerKey = row.seller_id || normalizeEmail(row.seller_email) || '__unassigned__';
            const clientKey = normalizeRut(row.client_rut) || normalizeSearchText(row.client_name) || row.client_id || row.id;
            const key = `${sellerKey}::${clientKey}`;
            const existing = grouped.get(key);
            const outstanding = Number(row.outstanding_amount || row.amount || 0);
            const overdue = Number(row.aging_days || 0) > 0 ? outstanding : 0;
            const dueTime = toComparableTime(row.due_date);

            if (existing) {
                existing.documents += 1;
                existing.outstanding_total += outstanding;
                existing.overdue_total += overdue;
                existing.max_aging_days = Math.max(existing.max_aging_days, Number(row.aging_days || 0));
                if (dueTime > toComparableTime(existing.latest_due_date)) {
                    existing.latest_due_date = row.due_date || null;
                }
                return;
            }

            grouped.set(key, {
                key,
                client_name: row.client_name || 'Sin cliente',
                client_rut: row.client_rut || '-',
                seller_id: row.seller_id || null,
                seller_name: row.seller_name || '',
                seller_email: row.seller_email || '',
                documents: 1,
                outstanding_total: outstanding,
                overdue_total: overdue,
                max_aging_days: Number(row.aging_days || 0),
                latest_due_date: row.due_date || null,
            });
        });

        return Array.from(grouped.values()).sort((a, b) => b.outstanding_total - a.outstanding_total);
    }, [filteredRows]);

    const sellerFilterOptions = useMemo(() => {
        const seen = new Set<string>();
        const options: Array<{ value: string; label: string }> = [];

        sellerOptions.forEach((seller) => {
            if (!seller?.id || seen.has(seller.id)) return;
            seen.add(seller.id);
            options.push({ value: seller.id, label: seller.full_name || seller.email || 'Sin nombre' });
        });

        rows.forEach((row) => {
            if (!row.seller_id || seen.has(row.seller_id)) return;
            seen.add(row.seller_id);
            options.push({ value: row.seller_id, label: row.seller_name || row.seller_email || 'Sin nombre' });
        });

        return options.sort((a, b) => a.label.localeCompare(b.label, 'es'));
    }, [sellerOptions, rows]);

    const activeStatusOptions = useMemo(() => {
        return Array.from(new Set(rows.map((row) => String(row.status || '').trim()).filter(Boolean)))
            .sort((a, b) => a.localeCompare(b, 'es'));
    }, [rows]);

    const buildLegacyProofRecord = (row: any): CollectionProofRecord[] => {
        if (!row?.id || !row?.payment_proof_path) return [];
        return [{
            id: `legacy-${row.id}`,
            collection_id: row.id,
            storage_path: row.payment_proof_path,
            file_name: row.payment_proof_name || 'comprobante_pago',
            mime_type: row.payment_proof_mime_type || null,
            uploaded_at: row.payment_proof_uploaded_at || null,
            uploaded_by: null,
        }];
    };

    const getRowProofs = (row: any): CollectionProofRecord[] => {
        const proofs = collectionProofsMap[row.id];
        if (proofs && proofs.length > 0) return proofs;
        return buildLegacyProofRecord(row);
    };

    const openClientDetail = async (clientSummary: any) => {
        setSelectedClientSummary(clientSummary);
        setClientDetailLoading(true);
        setClientDetailError(null);
        setClientDetailCrmSnapshot(null);

        const detailRows = filteredRows.filter((row) => {
            const sellerKey = row.seller_id || normalizeEmail(row.seller_email) || '__unassigned__';
            const clientKey = normalizeRut(row.client_rut) || normalizeSearchText(row.client_name) || row.client_id || row.id;
            return `${sellerKey}::${clientKey}` === clientSummary.key;
        });

        setClientDetailDebtSnapshot(buildCollectionsDebtSnapshotFromRows(detailRows));

        try {
            const crmSnapshot = await fetchCollectionsCrmCommercialSnapshotByRut(clientSummary.client_rut);
            setClientDetailCrmSnapshot(crmSnapshot);
        } catch (detailError: any) {
            console.error('Error loading collection client detail:', detailError);
            setClientDetailError(detailError?.message || 'No se pudo cargar el detalle comercial del cliente.');
        } finally {
            setClientDetailLoading(false);
        }
    };

    const fetchData = async () => {
        setLoading(true);
        setError(null);
        try {
            const [rowsRes, paidRowsRes, summaryRes, batchRes] = await Promise.all([
                supabase.from('vw_collections_pending_current').select('*').order('due_date', { ascending: true }).limit(COLLECTIONS_ROW_LIMIT),
                supabase.from('vw_collections_paid_history').select('*').order('paid_detected_at', { ascending: false }).limit(COLLECTIONS_ROW_LIMIT),
                supabase.from('vw_collections_seller_summary_current').select('*').limit(500),
                supabase.from('collections_import_batches').select('*').eq('is_active', true).order('created_at', { ascending: false }).limit(1).maybeSingle()
            ]);

            const firstError = rowsRes.error || paidRowsRes.error || summaryRes.error || batchRes.error;
            if (firstError) throw firstError;

            const loadedRows = rowsRes.data || [];
            const loadedPaidRows = paidRowsRes.data || [];
            setTruncated(
                loadedRows.length >= COLLECTIONS_ROW_LIMIT || loadedPaidRows.length >= COLLECTIONS_ROW_LIMIT
            );
            setAllRows(loadedRows);
            setAllPaidRows(loadedPaidRows);
            setAllSummary(summaryRes.data || []);
            setActiveBatch(batchRes.data || null);

            const collectionIds = Array.from(new Set(
                [...loadedRows, ...loadedPaidRows].map((row: any) => row.id).filter(Boolean)
            ));

            const initialDrafts: Record<string, string> = {};
            loadedRows.forEach((row: any) => {
                initialDrafts[row.id] = row.seller_comment || '';
            });
            setCommentDrafts(initialDrafts);
            setSellerAssignments((prev) => {
                const next = { ...prev };
                loadedRows.forEach((row: any) => {
                    if (row.seller_id && !next[row.id]) {
                        next[row.id] = row.seller_id;
                    }
                });
                return next;
            });

            const uniqueRuts = Array.from(new Set(
                loadedRows
                    .map((row: any) => normalizeRut(row.client_rut))
                    .filter(Boolean)
            ));

            /**
             * Comprobantes de pago y RUT ya registrados como clientes.
             *
             * Los comprobantes se pedian con los identificadores de todos los documentos en una
             * sola URL (~1.300 en produccion, ~50 KB). El servidor rechaza URLs de mas de ~8 KB
             * (414), el error se descartaba y los comprobantes no aparecian. Ahora se piden en
             * bloques; ambas consultas, y sus bloques, corren en paralelo.
             */
            const loadProofs = async () => {
                if (collectionIds.length === 0) return {};
                try {
                    const chunks = await Promise.all(
                        chunkArray(collectionIds, ID_FILTER_CHUNK_SIZE).map((chunk) => (supabase as any)
                            .from('collection_payment_proofs')
                            .select('id, collection_id, storage_path, file_name, mime_type, uploaded_at, uploaded_by')
                            .in('collection_id', chunk)
                            .order('uploaded_at', { ascending: false }))
                    );
                    const proofRows: CollectionProofRecord[] = [];
                    for (const { data, error: proofRowsError } of chunks) {
                        if (proofRowsError) throw proofRowsError;
                        proofRows.push(...((data || []) as CollectionProofRecord[]));
                    }
                    // Cada bloque viene ordenado; al juntarlos se reordena por fecha de carga.
                    proofRows.sort((left, right) => String(right.uploaded_at || '').localeCompare(String(left.uploaded_at || '')));
                    return proofRows.reduce((acc: Record<string, CollectionProofRecord[]>, proof: CollectionProofRecord) => {
                        if (!acc[proof.collection_id]) acc[proof.collection_id] = [];
                        acc[proof.collection_id].push(proof);
                        return acc;
                    }, {});
                } catch (proofLoadError) {
                    console.warn('No se pudieron cargar los comprobantes múltiples de cobranza:', proofLoadError);
                    return {};
                }
            };

            const loadExistingClientRuts = async () => {
                const matchingRuts = new Set<string>();
                if (uniqueRuts.length === 0) return matchingRuts;
                const chunks = await Promise.all(
                    chunkArray(uniqueRuts, ID_FILTER_CHUNK_SIZE).map((chunk) => supabase
                        .from('clients')
                        .select('rut')
                        .in('rut', chunk.map((rut) => {
                            if (rut.length < 2) return rut;
                            return `${rut.slice(0, -1)}-${rut.slice(-1)}`;
                        })))
                );
                for (const { data: clientsData, error: clientsError } of chunks) {
                    if (clientsError) throw clientsError;
                    (clientsData || []).forEach((client: any) => {
                        const normalized = normalizeRut(client.rut);
                        if (normalized) matchingRuts.add(normalized);
                    });
                }
                return matchingRuts;
            };

            const [proofsMap, existingRuts] = await Promise.all([loadProofs(), loadExistingClientRuts()]);
            setCollectionProofsMap(proofsMap);
            setExistingClientRutSet(existingRuts);
        } catch (e: any) {
            setError(e?.message || 'Error cargando cobranzas');
        } finally {
            setLoading(false);
        }
    };

    const fetchAssignableSellers = async () => {
        if (!canAssignSeller) return;

        try {
            const { data, error } = await supabase
                .from('profiles')
                .select('id, full_name, email, role, status')
                .eq('status', 'active')
                .order('full_name');

            if (error) throw error;

            const assignableRoles = new Set(['seller', 'jefe', 'manager', 'admin']);
            setSellerOptions((data || []).filter((row) => assignableRoles.has(String(row.role || '').toLowerCase())));
        } catch (e) {
            console.error('No se pudo cargar la lista de vendedores para cobranza', e);
        }
    };

    useEffect(() => {
        fetchData();
    }, []);

    useEffect(() => {
        fetchAssignableSellers();
    }, [canAssignSeller]);

    const downloadTemplate = async () => {
        const { utils, writeFile } = await loadXlsx();
        if (!canDownloadTemplate) {
            notify.warning('Solo usuarios con gestión de cobranzas pueden descargar la plantilla.');
            return;
        }
        const ws = utils.aoa_to_sheet([
            ['Codigo Cliente', 'Nombre', 'Docto', 'Serie', 'Numero', 'Vencimiento', '( > 90 ) $', '(61 - 90) $', '(31 - 60) $', '( 0 - 30) $', 'Saldo $'],
            ['76.123.456-7', 'Clinica Norte', 'FVAELECT', '', '100234', '2026-03-01', '0', '0', '0', '1500000', '1500000'],
            ['Saldo Cliente', '', '', '', '', '', '0', '0', '0', '1500000', '1500000']
        ]);
        const wb = utils.book_new();
        utils.book_append_sheet(wb, ws, 'cobranzas');
        writeFile(wb, 'plantilla_cobranzas_erp.xlsx');
    };

    const downloadCurrent = async () => {
        const { utils, writeFile } = await loadXlsx();
        const exportRows = filteredRows.map((row) => ({
            seller_email: row.seller_email || '',
            seller_name: row.seller_name || '',
            client_name: row.client_name || '',
            client_rut: row.client_rut || '',
            document_number: row.document_number || '',
            due_date: row.due_date || '',
            amount: Number(row.amount || 0),
            outstanding_amount: Number(row.outstanding_amount || 0),
            status: row.status || '',
            seller_comment: row.seller_comment || '',
            aging_days: Number(row.aging_days || 0)
        }));
        const ws = utils.json_to_sheet(exportRows);
        const wb = utils.book_new();
        utils.book_append_sheet(wb, ws, 'cobranzas_activas');
        writeFile(wb, isSeller ? 'mis_cobranzas.xlsx' : 'cobranzas_activas.xlsx');
    };

    const resetFilters = () => {
        setSellerFilter('all');
        setSearchQuery('');
        setSearchScope('all');
        setActiveStatusFilter('all');
        setAgingFilter('all');
        setCommentFilter('all');
        setProofFilter('all');
        setActiveSortField('outstanding_amount');
        setActiveSortDirection('desc');
        setPaidSortField('paid_detected_at');
        setPaidSortDirection('desc');
    };

    const downloadRejected = async () => {
        const { utils, writeFile } = await loadXlsx();
        if (rejectedRows.length === 0) return;
        const ws = utils.json_to_sheet(rejectedRows);
        const wb = utils.book_new();
        utils.book_append_sheet(wb, ws, 'filas_rechazadas');
        writeFile(wb, 'cobranzas_filas_rechazadas.xlsx');
    };

    const uploadFile = async (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        if (!canUpload) {
            notify.warning('Solo usuarios con gestión de cobranzas pueden cargar cobranzas.');
            e.target.value = '';
            return;
        }

        setUploading(true);
        setRejectedRows([]);
        try {
            const ext = file.name.split('.').pop()?.toLowerCase();
            if (!ext || !['xlsx', 'xls', 'csv'].includes(ext)) {
                throw new Error('Formato no soportado. Usa .xlsx, .xls o .csv');
            }

            const buffer = await file.arrayBuffer();
            const parsed = await parseCollectionsImportFile(buffer);
            if (parsed.valid.length === 0) {
                throw new Error('No se encontraron filas válidas. Verifica que el archivo corresponda al formato del ERP o a la plantilla histórica.');
            }
            setRejectedRows(parsed.rejected);

            /**
             * Confirmacion previa, obligatoria.
             *
             * La carga reemplaza el lote completo: todo documento que no venga en el
             * archivo queda registrado como cobrado. Un archivo incompleto o equivocado
             * borra deuda real, y eso ya ocurrio en produccion. Antes de aplicar nada se
             * muestra exactamente cuanta deuda pasaria a cobrada.
             */
            const normalizarDocumento = (value: unknown) => String(value ?? '').trim().toLowerCase();

            const documentosEntrantes = new Set(
                parsed.valid.map((fila) => normalizarDocumento(fila.document_number))
            );
            const documentosRechazados = new Set(
                parsed.rejected.map((fila) => normalizarDocumento(fila.document_number)).filter(Boolean)
            );

            const pasaranACobrados = allRows.filter(
                (documento: any) => !documentosEntrantes.has(normalizarDocumento(documento.document_number))
            );
            const montoACobrados = pasaranACobrados.reduce(
                (total: number, documento: any) => total + Number(documento.outstanding_amount || 0),
                0
            );
            // Un documento ausente por una fila rechazada casi nunca esta cobrado: falta
            // por un problema de formato. Se destaca aparte porque es el caso peligroso.
            const ausentesPorRechazo = pasaranACobrados.filter(
                (documento: any) => documentosRechazados.has(normalizarDocumento(documento.document_number))
            ).length;

            const lineas = [
                `Vas a reemplazar la cobranza vigente con "${file.name}".`,
                '',
                `Documentos en el archivo: ${parsed.valid.length}`,
                `Documentos vigentes hoy: ${allRows.length}`
            ];

            if (parsed.rejected.length > 0) {
                lineas.push(`Filas rechazadas por formato: ${parsed.rejected.length}`);
            }

            if (pasaranACobrados.length > 0) {
                lineas.push(
                    '',
                    `PASARAN A COBRADOS: ${pasaranACobrados.length} documento(s) por $${Math.round(montoACobrados).toLocaleString('es-CL')}`
                );
                if (ausentesPorRechazo > 0) {
                    lineas.push(
                        `ATENCION: ${ausentesPorRechazo} de ellos faltan por filas rechazadas, no porque se hayan pagado.`
                    );
                }
                lineas.push('', 'Si el archivo está incompleto o no corresponde, esa deuda se dará por cobrada.');
            } else {
                lineas.push('', 'Ningún documento pasará a cobrado.');
            }

            lineas.push('', '¿Continuar?');

            if (!await confirmAction(lineas.join('\n'))) {
                return;
            }

            await uploadCollectionsSnapshot(supabase, {
                fileName: file.name,
                uploadedBy: profile?.id || null,
                rows: parsed.valid,
                format: parsed.detectedFormat === 'erp' ? 'erp' : 'full'
            });

            const rejectedNotice = parsed.rejected.length > 0 ? ` Filas rechazadas: ${parsed.rejected.length}.` : '';
            notify.success(`Sincronización completada. Documentos vigentes cargados: ${parsed.valid.length}.${rejectedNotice} Lo que no venía en este archivo quedó marcado como pagado.`);
            fetchData();
        } catch (err: any) {
            notify.error(`Error cargando cobranzas: ${err?.message || 'desconocido'}`);
        } finally {
            setUploading(false);
            e.target.value = '';
        }
    };

    const totals = useMemo(() => {
        const docs = filteredRows.length;
        const outstanding = filteredRows.reduce((acc, row) => acc + Number(row.outstanding_amount || 0), 0);
        const overdue = filteredRows.filter(row => Number(row.aging_days || 0) > 0).reduce((acc, row) => acc + Number(row.outstanding_amount || 0), 0);
        return { docs, outstanding, overdue };
    }, [filteredRows]);

    const paidTotals = useMemo(() => {
        const docs = filteredPaidRows.length;
        const amount = filteredPaidRows.reduce((acc, row) => acc + Number(row.amount || 0), 0);
        return { docs, amount };
    }, [filteredPaidRows]);

    const missingSellerCount = useMemo(
        () => rows.filter((row) => !row.seller_id && !normalizeEmail(row.seller_email)).length,
        [rows]
    );

    const saveSellerComment = async (row: any) => {
        if (!canEditComment) return;
        const draft = (commentDrafts[row.id] ?? '').trim();
        setSavingCommentId(row.id);
        try {
            const payload: any = {
                seller_comment: draft || null,
                seller_comment_updated_at: new Date().toISOString(),
                seller_comment_updated_by: profile?.id || null
            };
            const { error } = await supabase.from('collections_pending').update(payload).eq('id', row.id);
            if (error) throw error;
            setAllRows(prev => prev.map((r: any) => r.id === row.id ? { ...r, seller_comment: draft || null } : r));
        } catch (e: any) {
            notify.error(`No se pudo guardar descargo: ${e?.message || 'desconocido'}`);
        } finally {
            setSavingCommentId(null);
        }
    };

    const uploadCollectionProofs = async (row: any, files: File[]) => {
        if (!profile?.id) throw new Error('No autenticado');
        if (!canEditComment) throw new Error('Sin permisos para subir comprobantes');

        if (files.length === 0) throw new Error('Debes seleccionar al menos un comprobante.');

        const uploadedProofs: CollectionProofRecord[] = [];

        for (const file of files) {
            const mimeType = file.type || 'application/octet-stream';
            if (!ALLOWED_COLLECTION_PROOF_TYPES.has(mimeType)) {
                throw new Error('Formato no permitido. Usa PDF, JPG, PNG, WEBP o HEIC.');
            }
            if (file.size > MAX_COLLECTION_PROOF_BYTES) {
                throw new Error('El archivo supera el máximo de 20MB.');
            }

            const fileName = sanitizeFileName(file.name || 'comprobante_pago');
            const path = `${profile.id}/collections/${row.id}/${Date.now()}_${fileName}`;

            const { error: uploadError } = await supabase.storage
                .from(PAYMENT_PROOFS_BUCKET)
                .upload(path, file, { contentType: mimeType, upsert: false });
            if (uploadError) throw uploadError;

            const proofPayload = {
                collection_id: row.id,
                storage_path: path,
                file_name: file.name || fileName,
                mime_type: mimeType,
                uploaded_by: profile.id
            };

            const { data: insertedProof, error: insertProofError } = await (supabase as any)
                .from('collection_payment_proofs')
                .insert(proofPayload)
                .select('id, collection_id, storage_path, file_name, mime_type, uploaded_at, uploaded_by')
                .single();
            if (insertProofError) throw insertProofError;

            uploadedProofs.push(insertedProof as CollectionProofRecord);
        }

        const latestProof = uploadedProofs[uploadedProofs.length - 1];
        const payload = {
            payment_proof_path: latestProof.storage_path,
            payment_proof_name: latestProof.file_name,
            payment_proof_mime_type: latestProof.mime_type,
            payment_proof_uploaded_at: latestProof.uploaded_at || new Date().toISOString(),
            payment_proof_uploaded_by: profile.id
        };

        const { error: updateError } = await supabase
            .from('collections_pending')
            .update(payload)
            .eq('id', row.id);
        if (updateError) throw updateError;

        setAllRows((prev) => prev.map((item: any) => item.id === row.id ? { ...item, ...payload } : item));
        setAllPaidRows((prev) => prev.map((item: any) => item.id === row.id ? { ...item, ...payload } : item));
        setCollectionProofsMap((prev) => {
            const existing = prev[row.id] || buildLegacyProofRecord(row);
            const dedupedExisting = existing.filter((proof) => !uploadedProofs.some((uploaded) => uploaded.storage_path === proof.storage_path));
            return {
                ...prev,
                [row.id]: [...uploadedProofs.slice().reverse(), ...dedupedExisting].sort(
                    (left, right) => toComparableTime(right.uploaded_at) - toComparableTime(left.uploaded_at)
                )
            };
        });

        return uploadedProofs;
    };

    const handleProofUploadClick = (row: any) => {
        if (!canEditComment) return;
        setProofTargetRow(row);
        proofInputRef.current?.click();
    };

    const handleProofFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(event.target.files || []);
        const targetRow = proofTargetRow;
        event.target.value = '';
        if (files.length === 0 || !targetRow) return;

        setProofUploadingId(targetRow.id);
        try {
            const normalizedFiles: File[] = [];
            for (const file of files) {
                const inMemoryFile = await materializeBrowserFile(file);
                const normalizedFile = await convertHeicToJpeg(inMemoryFile);
                normalizedFiles.push(normalizedFile);
            }

            await uploadCollectionProofs(targetRow, normalizedFiles);
            try {
                await sendCollectionPaymentEmail({
                    attachments: normalizedFiles,
                    row: {
                        client_name: targetRow.client_name,
                        client_rut: targetRow.client_rut,
                        document_number: targetRow.document_number,
                        due_date: targetRow.due_date,
                        amount: targetRow.amount,
                        outstanding_amount: targetRow.outstanding_amount,
                        seller_comment: commentDrafts[targetRow.id] ?? targetRow.seller_comment,
                        client_id: targetRow.client_id || null,
                    },
                    profileId: profile?.id || null,
                    senderEmail: profile?.email || null,
                    senderName: (profile as any)?.full_name || null,
                });
                const convertedHeicCount = files.filter((file) => isHeicLikeFile(file)).length;
                if (normalizedFiles.length > 1) {
                    notify.success(convertedHeicCount > 0
                        ? `Se cargaron ${normalizedFiles.length} comprobantes, incluyendo ${convertedHeicCount} HEIC convertidos a JPG, y se enviaron a pagos correctamente.`
                        : `Se cargaron ${normalizedFiles.length} comprobantes y se enviaron a pagos correctamente.`);
                } else {
                    notify.success(convertedHeicCount > 0
                        ? 'Comprobante HEIC convertido a JPG, cargado y enviado a pagos correctamente.'
                        : 'Comprobante de pago cargado y enviado a pagos correctamente.');
                }
            } catch (emailError: any) {
                notify.error(`Comprobante cargado, pero el correo a pagos falló: ${emailError?.message || 'desconocido'}`);
            }
        } catch (uploadError: any) {
            notify.error(`No se pudo cargar el comprobante: ${uploadError?.message || 'desconocido'}`);
        } finally {
            setProofUploadingId(null);
            setProofTargetRow(null);
        }
    };

    const openCollectionProof = async (proof: { storage_path: string; file_name?: string | null; id?: string | null }) => {
        if (!proof?.storage_path) return;
        setProofOpeningId(proof.id || proof.storage_path);
        try {
            const { data, error: signedUrlError } = await supabase.storage
                .from(PAYMENT_PROOFS_BUCKET)
                .createSignedUrl(proof.storage_path, 60 * 60);
            if (signedUrlError) throw signedUrlError;
            window.open(data.signedUrl, '_blank', 'noopener,noreferrer');
        } catch (openError: any) {
            notify.error(`No se pudo abrir el comprobante: ${openError?.message || 'desconocido'}`);
        } finally {
            setProofOpeningId(null);
        }
    };

    const assignSeller = async (row: any) => {
        if (!canAssignSeller) return;

        const sellerId = sellerAssignments[row.id];
        if (!sellerId) {
            notify.warning('Selecciona un vendedor antes de guardar la asignación.');
            return;
        }

        const normalizedRut = normalizeRut(row.client_rut);
        if (normalizedRut && !existingClientRutSet.has(normalizedRut)) {
            setClientCreationContext({ row, sellerId });
            return;
        }

        setAssigningSellerId(row.id);
        try {
            const { data, error } = await supabase.rpc('assign_collection_seller', {
                p_collection_id: row.id,
                p_seller_id: sellerId
            } as any);
            if (error) throw error;

            const updatedDocuments = Number(data?.updated_documents || 0);
            const updatedClients = Number(data?.updated_clients || 0);
            notify.success(`Vendedor asignado correctamente. Documentos actualizados: ${updatedDocuments}. Clientes corregidos: ${updatedClients}.`);
            await fetchData();
        } catch (e: any) {
            notify.error(`No se pudo asignar vendedor: ${e?.message || 'desconocido'}`);
        } finally {
            setAssigningSellerId(null);
        }
    };

    const handleCreateClientFromCollection = async (formData: Partial<Client>) => {
        if (!clientCreationContext) return;

        const normalizedRut = normalizeRut(formData.rut || clientCreationContext.row.client_rut);
        if (!normalizedRut) {
            throw new Error('El cliente debe tener un RUT válido para crearse desde cobranza.');
        }

        const formattedRut = `${normalizedRut.slice(0, -1)}-${normalizedRut.slice(-1)}`;
        const finalAddress = String(formData.address || '').trim() || 'Dirección por actualizar';
        const finalComuna = String(formData.comuna || '').trim() || null;
        const finalLat = Number(formData.lat || 0);
        const finalLng = Number(formData.lng || 0);

        const clientPayload = {
            id: crypto.randomUUID(),
            name: String(formData.name || clientCreationContext.row.client_name || '').trim(),
            rut: formattedRut,
            phone: String(formData.phone || '').trim(),
            email: String(formData.email || '').trim(),
            address: finalAddress,
            office: String(formData.office || '').trim() || null,
            lat: Number.isFinite(finalLat) ? finalLat : 0,
            lng: Number.isFinite(finalLng) ? finalLng : 0,
            notes: String(formData.notes || 'Creado desde módulo de cobranzas').trim(),
            created_by: clientCreationContext.sellerId,
            pending_seller_email: null,
            status: 'active',
            zone: 'Santiago',
            giro: String(formData.giro || '').trim() || null,
            comuna: finalComuna,
            credit_days: 0,
            purchase_contact: String(formData.purchase_contact || '').trim() || null
        };

        const { error: insertError } = await supabase.from('clients').insert(clientPayload);
        if (insertError) throw insertError;

        setExistingClientRutSet((prev) => new Set([...prev, normalizedRut]));

        const targetRow = clientCreationContext.row;
        const targetSeller = clientCreationContext.sellerId;
        setClientCreationContext(null);
        setSellerAssignments((prev) => ({ ...prev, [targetRow.id]: targetSeller }));

        setAssigningSellerId(targetRow.id);
        try {
            const { data, error } = await supabase.rpc('assign_collection_seller', {
                p_collection_id: targetRow.id,
                p_seller_id: targetSeller
            } as any);
            if (error) throw error;

            const updatedDocuments = Number(data?.updated_documents || 0);
            const updatedClients = Number(data?.updated_clients || 0);
            notify.success(`Cliente creado y vendedor asignado correctamente. Documentos actualizados: ${updatedDocuments}. Clientes corregidos: ${updatedClients}.`);
            await fetchData();
        } finally {
            setAssigningSellerId(null);
        }
    };

    if (!hasPermission('VIEW_COLLECTIONS')) {
        return <div className="p-10 text-center font-bold">Acceso denegado</div>;
    }

    return (
        <>
        <div className="space-y-6 pb-20">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                    <h2 className="text-2xl sm:text-4xl font-black text-gray-900">Cobranzas</h2>
                    <p className="text-gray-500 font-medium">Dataset oficial cargado por Excel/CSV. Los pedidos del CRM no suman cobranza.</p>
                </div>
                <button onClick={fetchData} className="self-start sm:self-auto shrink-0 px-4 py-2 rounded-xl bg-slate-900 text-white font-bold">Actualizar</button>
            </div>

            {error && <div className="p-4 bg-red-50 text-red-700 rounded-xl border border-red-100">{error}</div>}
            {loading && <div className="p-4 bg-gray-50 rounded-xl border">Cargando...</div>}

            <div className="bg-white border rounded-2xl p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                        <h3 className="font-black text-lg">Carga masiva de cobranzas</h3>
                        <p className="text-sm text-gray-500">
                            Sincronización por snapshot del ERP. Los documentos que sigan viniendo conservan el descargo del vendedor; los que desaparecen se marcan como pagados.
                        </p>
                        {activeBatch && (
                            <p className="text-xs text-gray-500 mt-1 break-all">
                                Batch activo: <span className="font-bold">{String(activeBatch.id).slice(0, 8)}</span> • Archivo: {activeBatch.file_name} • Filas: {activeBatch.row_count}
                            </p>
                        )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                        {canDownloadTemplate && (
                            <button onClick={downloadTemplate} className="px-3 py-2 rounded-xl border font-bold text-sm inline-flex items-center gap-2">
                                <Download size={14} /> Descargar plantilla
                            </button>
                        )}
                        <button onClick={downloadCurrent} className="px-3 py-2 rounded-xl border font-bold text-sm inline-flex items-center gap-2">
                            <Download size={14} /> Descargar datos
                        </button>
                        {rejectedRows.length > 0 && (
                            <button onClick={downloadRejected} className="px-3 py-2 rounded-xl border font-bold text-sm inline-flex items-center gap-2 text-amber-700">
                                <Download size={14} /> Exportar rechazadas ({rejectedRows.length})
                            </button>
                        )}
                        <input
                            ref={fileInputRef}
                            type="file"
                            accept=".xlsx,.xls,.csv"
                            className="hidden"
                            onChange={uploadFile}
                        />
                        <button
                            onClick={() => fileInputRef.current?.click()}
                            disabled={uploading || !canUpload}
                            className={`px-3 py-2 rounded-xl font-bold text-sm inline-flex items-center gap-2 ${uploading || !canUpload ? 'bg-gray-200 text-gray-500' : 'bg-slate-900 text-white'}`}
                        >
                            <Upload size={14} /> {uploading ? 'Cargando...' : 'Subir archivo'}
                        </button>
                    </div>
                </div>

                {!canUpload && (
                    <div className="p-3 rounded-xl bg-blue-50 border border-blue-100 text-blue-700 text-sm">
                        Solo usuarios con gestión de cobranzas pueden subir archivos. Tú puedes visualizar tus cobranzas asignadas y registrar descargos.
                    </div>
                )}

                {canAssignSeller && missingSellerCount > 0 && (
                    <div className="p-3 rounded-xl bg-amber-50 border border-amber-100 text-amber-700 text-sm">
                        Hay {missingSellerCount} documento(s) sin vendedor resuelto. Puedes asignarlos manualmente y el sistema corregirá también el cliente para próximas cargas.
                    </div>
                )}

                {rejectedRows.length > 0 && (
                    <div className="p-3 rounded-xl bg-amber-50 border border-amber-100 text-amber-700 text-sm">
                        {rejectedRows.length} fila(s) fueron rechazadas por validación estricta. Puedes descargar el detalle en "Exportar rechazadas".
                    </div>
                )}

                {truncated && (
                    <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-4">
                        <p className="text-sm font-black text-amber-900">Cifras incompletas</p>
                        <p className="mt-1 text-xs font-medium text-amber-800">
                            Se alcanzó el límite de {COLLECTIONS_ROW_LIMIT.toLocaleString('es-CL')} documentos por carga,
                            así que la lista está recortada y los totales de abajo no reflejan el universo completo.
                            Usa los filtros para acotar la vista o avisa para ampliar el límite.
                        </p>
                    </div>
                )}

                <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                    <div className="p-3 rounded-xl bg-gray-50 border"><p className="text-xs text-gray-500">Documentos</p><p className="text-xl font-black">{totals.docs}</p></div>
                    <div className="p-3 rounded-xl bg-gray-50 border"><p className="text-xs text-gray-500">Saldo total</p><p className="text-xl font-black">${totals.outstanding.toLocaleString('es-CL')}</p></div>
                    <div className="col-span-2 md:col-span-1 p-3 rounded-xl bg-gray-50 border"><p className="text-xs text-gray-500">Saldo vencido</p><p className="text-xl font-black text-red-600">${totals.overdue.toLocaleString('es-CL')}</p></div>
                </div>

            </div>

            <div className="bg-white border rounded-2xl p-4 space-y-4">
                <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                    <div>
                        <h3 className="font-black text-lg">Filtros y orden</h3>
                        <p className="text-sm text-gray-500">Busca por cliente o factura, prioriza montos y depura cartera activa e historial pagado.</p>
                    </div>
                    <button
                        onClick={resetFilters}
                        className="px-3 py-2 rounded-xl border border-gray-200 text-sm font-bold text-gray-700"
                    >
                        Limpiar filtros
                    </button>
                </div>

                <div className="grid md:grid-cols-3 gap-3">
                    <div className="md:col-span-2">
                        <label className="block text-xs font-bold uppercase tracking-[0.2em] text-gray-500 mb-2">Buscar</label>
                        <input
                            value={searchQuery}
                            onChange={(ev) => setSearchQuery(ev.target.value)}
                            placeholder="Cliente, RUT, factura, vendedor o comentario..."
                            className="w-full px-3 py-2 rounded-xl border border-gray-200 text-base sm:text-sm"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-bold uppercase tracking-[0.2em] text-gray-500 mb-2">Campo de búsqueda</label>
                        <select
                            value={searchScope}
                            onChange={(ev) => setSearchScope(ev.target.value as 'all' | 'client' | 'invoice')}
                            className="w-full px-3 py-2 rounded-xl border border-gray-200 text-base sm:text-sm"
                        >
                            <option value="all">Todos los campos</option>
                            <option value="client">Solo cliente</option>
                            <option value="invoice">Solo factura / documento</option>
                        </select>
                    </div>
                </div>

                <div className="grid md:grid-cols-2 xl:grid-cols-4 gap-3">
                    {canFilterBySeller && (
                        <div>
                            <label className="block text-xs font-bold uppercase tracking-[0.2em] text-gray-500 mb-2">Filtrar por vendedor</label>
                            <select
                                value={sellerFilter}
                                onChange={(ev) => setSellerFilter(ev.target.value)}
                                className="w-full px-3 py-2 rounded-xl border border-gray-200 text-base sm:text-sm"
                            >
                                <option value="all">Todos los vendedores</option>
                                <option value="__unassigned__">Sin vendedor asignado</option>
                                {sellerFilterOptions.map((option) => (
                                    <option key={option.value} value={option.value}>{option.label}</option>
                                ))}
                            </select>
                        </div>
                    )}
                    <div>
                        <label className="block text-xs font-bold uppercase tracking-[0.2em] text-gray-500 mb-2">Estado documento</label>
                        <select
                            value={activeStatusFilter}
                            onChange={(ev) => setActiveStatusFilter(ev.target.value)}
                            className="w-full px-3 py-2 rounded-xl border border-gray-200 text-base sm:text-sm"
                        >
                            <option value="all">Todos los estados</option>
                            {activeStatusOptions.map((status) => (
                                <option key={status} value={status}>{status}</option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="block text-xs font-bold uppercase tracking-[0.2em] text-gray-500 mb-2">Antigüedad</label>
                        <select
                            value={agingFilter}
                            onChange={(ev) => setAgingFilter(ev.target.value as 'all' | 'overdue' | 'upcoming' | 'critical_30' | 'critical_90')}
                            className="w-full px-3 py-2 rounded-xl border border-gray-200 text-base sm:text-sm"
                        >
                            <option value="all">Todas</option>
                            <option value="overdue">Solo vencidas</option>
                            <option value="upcoming">Aún no vencidas</option>
                            <option value="critical_30">Mora 30+ días</option>
                            <option value="critical_90">Mora 90+ días</option>
                        </select>
                    </div>
                    <div>
                        <label className="block text-xs font-bold uppercase tracking-[0.2em] text-gray-500 mb-2">Comprobante</label>
                        <select
                            value={proofFilter}
                            onChange={(ev) => setProofFilter(ev.target.value as 'all' | 'with_proof' | 'without_proof')}
                            className="w-full px-3 py-2 rounded-xl border border-gray-200 text-base sm:text-sm"
                        >
                            <option value="all">Todos</option>
                            <option value="with_proof">Con comprobante</option>
                            <option value="without_proof">Sin comprobante</option>
                        </select>
                    </div>
                </div>

                <div className="grid md:grid-cols-2 xl:grid-cols-4 gap-3">
                    <div>
                        <label className="block text-xs font-bold uppercase tracking-[0.2em] text-gray-500 mb-2">Descargo</label>
                        <select
                            value={commentFilter}
                            onChange={(ev) => setCommentFilter(ev.target.value as 'all' | 'with_comment' | 'without_comment')}
                            className="w-full px-3 py-2 rounded-xl border border-gray-200 text-base sm:text-sm"
                        >
                            <option value="all">Todos</option>
                            <option value="with_comment">Con descargo</option>
                            <option value="without_comment">Sin descargo</option>
                        </select>
                    </div>
                    <div>
                        <label className="block text-xs font-bold uppercase tracking-[0.2em] text-gray-500 mb-2">Orden activos por</label>
                        <select
                            value={activeSortField}
                            onChange={(ev) => setActiveSortField(ev.target.value as 'outstanding_amount' | 'amount' | 'due_date' | 'aging_days' | 'client_name' | 'document_number')}
                            className="w-full px-3 py-2 rounded-xl border border-gray-200 text-base sm:text-sm"
                        >
                            <option value="outstanding_amount">Saldo pendiente</option>
                            <option value="amount">Monto documento</option>
                            <option value="due_date">Fecha vencimiento</option>
                            <option value="aging_days">Días de mora</option>
                            <option value="client_name">Cliente</option>
                            <option value="document_number">Factura / documento</option>
                        </select>
                    </div>
                    <div>
                        <label className="block text-xs font-bold uppercase tracking-[0.2em] text-gray-500 mb-2">Dirección activos</label>
                        <select
                            value={activeSortDirection}
                            onChange={(ev) => setActiveSortDirection(ev.target.value as 'asc' | 'desc')}
                            className="w-full px-3 py-2 rounded-xl border border-gray-200 text-base sm:text-sm"
                        >
                            <option value="desc">Descendente</option>
                            <option value="asc">Ascendente</option>
                        </select>
                    </div>
                    <div>
                        <label className="block text-xs font-bold uppercase tracking-[0.2em] text-gray-500 mb-2">Orden historial por</label>
                        <select
                            value={paidSortField}
                            onChange={(ev) => setPaidSortField(ev.target.value as 'amount' | 'paid_detected_at' | 'due_date' | 'client_name' | 'document_number')}
                            className="w-full px-3 py-2 rounded-xl border border-gray-200 text-base sm:text-sm"
                        >
                            <option value="paid_detected_at">Fecha pagado detectado</option>
                            <option value="amount">Monto documento</option>
                            <option value="due_date">Fecha vencimiento</option>
                            <option value="client_name">Cliente</option>
                            <option value="document_number">Factura / documento</option>
                        </select>
                    </div>
                </div>

                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div className="p-3 rounded-xl bg-gray-50 border">
                        <p className="text-xs text-gray-500">Activos filtrados</p>
                        <p className="text-xl font-black">{filteredRows.length}</p>
                    </div>
                    <div className="p-3 rounded-xl bg-gray-50 border">
                        <p className="text-xs text-gray-500">Histórico filtrado</p>
                        <p className="text-xl font-black">{filteredPaidRows.length}</p>
                    </div>
                    <div className="col-span-2 md:col-span-1 p-3 rounded-xl bg-gray-50 border">
                        <p className="text-xs text-gray-500">Saldo activo filtrado</p>
                        <p className="text-xl font-black">${totals.outstanding.toLocaleString('es-CL')}</p>
                    </div>
                    <div className="col-span-2 md:col-span-1">
                        <label className="block text-xs font-bold uppercase tracking-[0.2em] text-gray-500 mb-2">Dirección historial</label>
                        <select
                            value={paidSortDirection}
                            onChange={(ev) => setPaidSortDirection(ev.target.value as 'asc' | 'desc')}
                            className="w-full px-3 py-2 rounded-xl border border-gray-200 text-base sm:text-sm"
                        >
                            <option value="desc">Descendente</option>
                            <option value="asc">Ascendente</option>
                        </select>
                    </div>
                </div>
            </div>

            <div className="grid lg:grid-cols-3 gap-4">
                <div className="space-y-4 lg:col-span-1">
                    <div className="bg-white border rounded-2xl p-4">
                        <h3 className="font-black mb-3">Resumen por vendedor</h3>
                        <div className="space-y-2 max-h-[220px] overflow-auto">
                            {filteredSummary.map((s) => (
                                <div key={s.seller_key} className="p-3 rounded-xl border">
                                    <p className="text-sm font-bold break-all">{s.seller_name || s.seller_email || 'Sin vendedor'}</p>
                                    <p className="text-xs text-gray-500">Docs: {Number(s.documents || 0)}</p>
                                    <p className="text-xs text-gray-500">Pendiente: ${Number(s.outstanding_total || 0).toLocaleString('es-CL')}</p>
                                    <p className="text-xs text-red-600">Vencido: ${Number(s.overdue_total || 0).toLocaleString('es-CL')}</p>
                                </div>
                            ))}
                            {filteredSummary.length === 0 && <p className="text-xs text-gray-500">Sin datos cargados.</p>}
                        </div>
                    </div>

                    <div className="bg-white border rounded-2xl p-4">
                        <div className="flex items-center justify-between gap-3 mb-3">
                            <div className="min-w-0">
                                <h3 className="font-black">Resumen por cliente</h3>
                                <p className="text-xs text-gray-500">Deuda consolidada por cliente dentro de cada vendedor.</p>
                            </div>
                            <span className="shrink-0 text-xs font-bold text-gray-500">{filteredClientSummary.length} cliente(s)</span>
                        </div>
                        <div className="space-y-2 max-h-[420px] overflow-auto">
                            {filteredClientSummary.map((item) => (
                                <div key={item.key} className="p-3 rounded-xl border">
                                    <p className="text-sm font-bold break-words">{item.client_name}</p>
                                    <p className="text-[11px] text-gray-500">{item.client_rut}</p>
                                    <p className="mt-1 text-[11px] text-gray-500 break-all">
                                        {item.seller_name || item.seller_email || 'Sin vendedor'}
                                    </p>
                                    <div className="mt-2 grid grid-cols-2 gap-2 text-[11px]">
                                        <div>
                                            <p className="text-gray-400 uppercase tracking-[0.18em] font-bold">Docs</p>
                                            <p className="font-bold text-gray-700">{item.documents}</p>
                                        </div>
                                        <div>
                                            <p className="text-gray-400 uppercase tracking-[0.18em] font-bold">Mora máx.</p>
                                            <p className="font-bold text-gray-700">{item.max_aging_days} días</p>
                                        </div>
                                        <div>
                                            <p className="text-gray-400 uppercase tracking-[0.18em] font-bold">Pendiente</p>
                                            <p className="font-bold text-gray-900">${item.outstanding_total.toLocaleString('es-CL')}</p>
                                        </div>
                                        <div>
                                            <p className="text-gray-400 uppercase tracking-[0.18em] font-bold">Vencido</p>
                                            <p className="font-bold text-red-600">${item.overdue_total.toLocaleString('es-CL')}</p>
                                        </div>
                                    </div>
                                    <p className="mt-2 text-[11px] text-gray-500">Último vencimiento: {formatShortDate(item.latest_due_date)}</p>
                                    <button
                                        onClick={() => void openClientDetail(item)}
                                        className="mt-3 w-full px-3 py-2 rounded-xl border border-indigo-200 text-indigo-700 text-xs font-black uppercase tracking-widest hover:bg-indigo-50 transition-colors"
                                    >
                                        Ver detalle
                                    </button>
                                </div>
                            ))}
                            {filteredClientSummary.length === 0 && <p className="text-xs text-gray-500">Sin datos consolidados.</p>}
                        </div>
                    </div>
                </div>

            <div className="bg-white border rounded-2xl p-4 lg:col-span-2">
                    <h3 className="font-black mb-3 inline-flex items-center gap-2"><DollarSign size={16} />Documentos</h3>
                    <div className="md:hidden space-y-3 max-h-[520px] overflow-y-auto">
                        {filteredRows.map((r) => (
                            <div key={r.id} className="border rounded-2xl p-4 space-y-3">
                                <div className="flex items-start justify-between gap-3">
                                    <div className="min-w-0">
                                        <p className="text-sm font-black text-gray-900 break-words">{r.client_name}</p>
                                        <p className="text-xs text-gray-500">{r.client_rut || '-'}</p>
                                        {canAssignSeller && normalizeRut(r.client_rut) && !existingClientRutSet.has(normalizeRut(r.client_rut)) && (
                                            <p className="mt-1 text-[11px] font-bold text-amber-700">Cliente no existe en CRM</p>
                                        )}
                                    </div>
                                    <span className="shrink-0 px-2 py-1 rounded-full bg-gray-100 text-[11px] font-bold text-gray-700">{r.status}</span>
                                </div>

                                <div className="grid grid-cols-2 gap-3 text-sm">
                                    <div>
                                        <p className="text-[11px] uppercase tracking-[0.2em] text-gray-400 font-bold">Documento</p>
                                        <p className="font-semibold text-gray-800 break-all">{r.document_number}</p>
                                    </div>
                                    <div>
                                        <p className="text-[11px] uppercase tracking-[0.2em] text-gray-400 font-bold">Vence</p>
                                        <p className="font-semibold text-gray-800">{formatShortDate(r.due_date)}</p>
                                    </div>
                                    <div className="col-span-2">
                                        <p className="text-[11px] uppercase tracking-[0.2em] text-gray-400 font-bold">Monto c/IVA</p>
                                        <p className="font-black text-lg text-gray-900">${Number(r.amount || 0).toLocaleString('es-CL')}</p>
                                    </div>
                                </div>

                                <div className="space-y-2">
                                    <p className="text-[11px] uppercase tracking-[0.2em] text-gray-400 font-bold">Vendedor</p>
                                    {r.seller_name || r.seller_email ? (
                                        <p className="text-sm text-gray-700 break-all">{r.seller_name || r.seller_email}</p>
                                    ) : canAssignSeller ? (
                                        <div className="space-y-2">
                                            <select
                                                value={sellerAssignments[r.id] || ''}
                                                onChange={(ev) => setSellerAssignments((prev) => ({ ...prev, [r.id]: ev.target.value }))}
                                                className="w-full px-3 py-2 rounded-xl border border-gray-200 text-base sm:text-sm"
                                            >
                                                <option value="">Asignar vendedor...</option>
                                                {sellerOptions.map((seller) => (
                                                    <option key={seller.id} value={seller.id}>
                                                        {seller.full_name || seller.email}
                                                    </option>
                                                ))}
                                            </select>
                                            <button
                                                onClick={() => assignSeller(r)}
                                                disabled={assigningSellerId === r.id || !sellerAssignments[r.id]}
                                                className="w-full px-3 py-2 rounded-xl bg-amber-600 text-white text-sm font-bold disabled:opacity-50"
                                            >
                                                {assigningSellerId === r.id ? 'Asignando...' : 'Asignar vendedor'}
                                            </button>
                                        </div>
                                    ) : (
                                        <p className="text-sm text-gray-500">-</p>
                                    )}
                                </div>

                                <div className="space-y-2">
                                    <p className="text-[11px] uppercase tracking-[0.2em] text-gray-400 font-bold">Descargo</p>
                                    {canEditComment ? (
                                        <div className="space-y-2">
                                            <textarea
                                                value={commentDrafts[r.id] ?? ''}
                                                onChange={(ev) => setCommentDrafts(prev => ({ ...prev, [r.id]: ev.target.value }))}
                                                placeholder="Cliente ya pagó / paga mañana / próxima semana..."
                                                rows={3}
                                                className="w-full px-3 py-2 rounded-xl border border-gray-200 text-base sm:text-sm resize-none"
                                            />
                                            <button
                                                onClick={() => saveSellerComment(r)}
                                                disabled={savingCommentId === r.id}
                                                className="w-full px-3 py-2 rounded-xl bg-slate-900 text-white text-sm font-bold disabled:opacity-50"
                                            >
                                                {savingCommentId === r.id ? 'Guardando...' : 'Guardar descargo'}
                                            </button>
                                            <div className="grid grid-cols-2 gap-2">
                                                <button
                                                    onClick={() => handleProofUploadClick(r)}
                                                    disabled={proofUploadingId === r.id}
                                                    className="px-3 py-2 rounded-xl border border-indigo-200 text-indigo-700 text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-50"
                                                >
                                                    <Paperclip size={14} />
                                                    {proofUploadingId === r.id ? 'Subiendo...' : 'Subir comprobantes'}
                                                </button>
                                                <button
                                                    onClick={() => setProofViewerRow(r)}
                                                    disabled={getRowProofs(r).length === 0}
                                                    className="px-3 py-2 rounded-xl border border-gray-200 text-gray-700 text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-50"
                                                >
                                                    <Eye size={14} />
                                                    {getRowProofs(r).length > 0 ? `Ver comprobantes (${getRowProofs(r).length})` : 'Sin comprobantes'}
                                                </button>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="space-y-2">
                                            <p className="text-sm text-gray-700 break-words">{r.seller_comment || '-'}</p>
                                            <button
                                                onClick={() => setProofViewerRow(r)}
                                                disabled={getRowProofs(r).length === 0}
                                                className="w-full px-3 py-2 rounded-xl border border-gray-200 text-gray-700 text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-50"
                                            >
                                                <Eye size={14} />
                                                {getRowProofs(r).length > 0 ? `Ver comprobantes (${getRowProofs(r).length})` : 'Sin comprobantes'}
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </div>
                        ))}
                        {filteredRows.length === 0 && <div className="py-6 text-center text-gray-500 text-sm">Sin documentos en dataset activo.</div>}
                    </div>

                    <div className="hidden md:block -mx-4 overflow-x-auto md:mx-0">
                        <div className="min-w-[1180px] px-4 md:px-0">
                        <div className="overflow-y-auto max-h-[520px]">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="text-left border-b">
                                    <th className="py-2 pr-2">Razón social</th>
                                    <th className="py-2 pr-2">RUT</th>
                                    <th className="py-2 pr-2">N° documento</th>
                                    <th className="py-2 pr-2">Vence</th>
                                    <th className="py-2 pr-2">Estado</th>
                                    <th className="py-2 pr-2">Monto c/IVA</th>
                                    <th className="py-2 pr-2">Vendedor</th>
                                    <th className="py-2 pr-2">Descargo</th>
                                </tr>
                            </thead>
                            <tbody>
                                {filteredRows.map((r) => (
                                    <tr key={r.id} className="border-b last:border-0 align-top">
                                        <td className="py-2 pr-2">{r.client_name}</td>
                                        <td className="py-2 pr-2">
                                            <div className="space-y-1">
                                                <span>{r.client_rut || '-'}</span>
                                                {canAssignSeller && normalizeRut(r.client_rut) && !existingClientRutSet.has(normalizeRut(r.client_rut)) && (
                                                    <span className="block text-[11px] font-bold text-amber-700">Cliente no existe en CRM</span>
                                                )}
                                            </div>
                                        </td>
                                        <td className="py-2 pr-2">{r.document_number}</td>
                                        <td className="py-2 pr-2 whitespace-nowrap">{formatShortDate(r.due_date)}</td>
                                        <td className="py-2 pr-2">{r.status}</td>
                                        <td className="py-2 pr-2 font-bold">${Number(r.amount || 0).toLocaleString('es-CL')}</td>
                                        <td className="py-2 pr-2 text-xs text-gray-600 min-w-[260px]">
                                            {r.seller_name || r.seller_email ? (
                                                <span>{r.seller_name || r.seller_email}</span>
                                            ) : canAssignSeller ? (
                                                <div className="flex items-center gap-2">
                                                    <select
                                                        value={sellerAssignments[r.id] || ''}
                                                        onChange={(ev) => setSellerAssignments((prev) => ({ ...prev, [r.id]: ev.target.value }))}
                                                        className="w-full px-2 py-1.5 rounded-lg border border-gray-200 text-xs"
                                                    >
                                                        <option value="">Asignar vendedor...</option>
                                                        {sellerOptions.map((seller) => (
                                                            <option key={seller.id} value={seller.id}>
                                                                {seller.full_name || seller.email}
                                                            </option>
                                                        ))}
                                                    </select>
                                                    <button
                                                        onClick={() => assignSeller(r)}
                                                        disabled={assigningSellerId === r.id || !sellerAssignments[r.id]}
                                                        className="px-2 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-bold disabled:opacity-50"
                                                    >
                                                        {assigningSellerId === r.id ? '...' : 'Asignar'}
                                                    </button>
                                                </div>
                                            ) : (
                                                <span>-</span>
                                            )}
                                        </td>
                                        <td className="py-2 pr-2 min-w-[260px]">
                                            {canEditComment ? (
                                                <div className="space-y-2">
                                                    <div className="flex items-center gap-2">
                                                        <input
                                                            type="text"
                                                            value={commentDrafts[r.id] ?? ''}
                                                            onChange={(ev) => setCommentDrafts(prev => ({ ...prev, [r.id]: ev.target.value }))}
                                                            placeholder="Cliente ya pagó / paga mañana / próxima semana..."
                                                            className="w-full px-2 py-1.5 rounded-lg border border-gray-200 text-xs"
                                                        />
                                                        <button
                                                            onClick={() => saveSellerComment(r)}
                                                            disabled={savingCommentId === r.id}
                                                            className="px-2 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-bold disabled:opacity-50"
                                                        >
                                                            {savingCommentId === r.id ? '...' : 'Guardar'}
                                                        </button>
                                                    </div>
                                                    <div className="flex items-center gap-2">
                                                        <button
                                                            onClick={() => handleProofUploadClick(r)}
                                                            disabled={proofUploadingId === r.id}
                                                            className="px-2 py-1.5 rounded-lg border border-indigo-200 text-indigo-700 text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                                                        >
                                                            <Paperclip size={12} />
                                                            {proofUploadingId === r.id ? 'Subiendo...' : 'Subir comprobantes'}
                                                        </button>
                                                        <button
                                                            onClick={() => setProofViewerRow(r)}
                                                            disabled={getRowProofs(r).length === 0}
                                                            className="px-2 py-1.5 rounded-lg border border-gray-200 text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                                                        >
                                                            <Eye size={12} />
                                                            {getRowProofs(r).length > 0 ? `Ver comprobantes (${getRowProofs(r).length})` : 'Sin comprobantes'}
                                                        </button>
                                                    </div>
                                                </div>
                                            ) : (
                                                <div className="space-y-2">
                                                    <span className="text-xs text-gray-600 block">{r.seller_comment || '-'}</span>
                                                    <button
                                                        onClick={() => setProofViewerRow(r)}
                                                        disabled={getRowProofs(r).length === 0}
                                                        className="px-2 py-1.5 rounded-lg border border-gray-200 text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                                                    >
                                                        <Eye size={12} />
                                                        {getRowProofs(r).length > 0 ? `Ver comprobantes (${getRowProofs(r).length})` : 'Sin comprobantes'}
                                                    </button>
                                                </div>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                                {filteredRows.length === 0 && <tr><td colSpan={8} className="py-6 text-center text-gray-500">Sin documentos en dataset activo.</td></tr>}
                            </tbody>
                        </table>
                        </div>
                        </div>
                    </div>
                </div>
            </div>

            <div className="bg-white border rounded-2xl p-4">
                <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 mb-3">
                    <div>
                        <h3 className="font-black text-lg">Historial pagado</h3>
                        <p className="text-sm text-gray-500">
                            Documentos que desaparecieron del snapshot del ERP y quedaron marcados como pagados.
                        </p>
                    </div>
                    <div className="grid grid-cols-2 gap-3 md:w-auto">
                        <div className="p-3 rounded-xl bg-gray-50 border min-w-0 md:min-w-[140px]">
                            <p className="text-xs text-gray-500">Documentos pagados</p>
                            <p className="text-xl font-black">{paidTotals.docs}</p>
                        </div>
                        <div className="p-3 rounded-xl bg-gray-50 border min-w-0 md:min-w-[160px]">
                            <p className="text-xs text-gray-500">Monto histórico</p>
                            <p className="text-lg sm:text-xl font-black text-emerald-700 break-all">${paidTotals.amount.toLocaleString('es-CL')}</p>
                        </div>
                    </div>
                </div>

                <div className="md:hidden space-y-3 max-h-[420px] overflow-y-auto">
                    {visiblePaidRows.map((r) => (
                        <div key={r.id} className="border rounded-2xl p-4 space-y-3">
                            <div className="min-w-0">
                                <p className="text-sm font-black text-gray-900 break-words">{r.client_name}</p>
                                <p className="text-xs text-gray-500">{r.client_rut || '-'}</p>
                            </div>
                            <div className="grid grid-cols-2 gap-3 text-sm">
                                <div>
                                    <p className="text-[11px] uppercase tracking-[0.2em] text-gray-400 font-bold">Documento</p>
                                    <p className="font-semibold text-gray-800 break-all">{r.document_number}</p>
                                </div>
                                <div>
                                    <p className="text-[11px] uppercase tracking-[0.2em] text-gray-400 font-bold">Vencía</p>
                                    <p className="font-semibold text-gray-800">{formatShortDate(r.due_date)}</p>
                                </div>
                                <div>
                                    <p className="text-[11px] uppercase tracking-[0.2em] text-gray-400 font-bold">Pagado detectado</p>
                                    <p className="font-semibold text-gray-800">{formatShortDate(r.paid_detected_at)}</p>
                                </div>
                                <div>
                                    <p className="text-[11px] uppercase tracking-[0.2em] text-gray-400 font-bold">Vendedor</p>
                                    <p className="font-semibold text-gray-800 break-all">{r.seller_name || r.seller_email || '-'}</p>
                                </div>
                                <div className="col-span-2">
                                    <p className="text-[11px] uppercase tracking-[0.2em] text-gray-400 font-bold">Monto c/IVA</p>
                                    <p className="font-black text-lg text-emerald-700">${Number(r.amount || 0).toLocaleString('es-CL')}</p>
                                </div>
                            </div>
                            <div>
                                <p className="text-[11px] uppercase tracking-[0.2em] text-gray-400 font-bold">Descargo</p>
                                <p className="mt-1 text-sm text-gray-700 break-words">{r.seller_comment || '-'}</p>
                                <button
                                    onClick={() => setProofViewerRow(r)}
                                    disabled={getRowProofs(r).length === 0}
                                    className="mt-2 w-full px-3 py-2 rounded-xl border border-gray-200 text-gray-700 text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-50"
                                >
                                    <Eye size={14} />
                                    {getRowProofs(r).length > 0 ? `Ver comprobantes (${getRowProofs(r).length})` : 'Sin comprobantes'}
                                </button>
                            </div>
                        </div>
                    ))}
                    {filteredPaidRows.length === 0 && <div className="py-6 text-center text-gray-500 text-sm">Sin historial pagado todavía.</div>}
                </div>

                <div className="hidden md:block -mx-4 overflow-x-auto md:mx-0">
                    <div className="min-w-[1080px] px-4 md:px-0">
                    <div className="overflow-y-auto max-h-[420px]">
                    <table className="w-full text-sm">
                        <thead>
                            <tr className="text-left border-b">
                                <th className="py-2 pr-2">Razón social</th>
                                <th className="py-2 pr-2">RUT</th>
                                <th className="py-2 pr-2">N° documento</th>
                                <th className="py-2 pr-2">Vencía</th>
                                <th className="py-2 pr-2">Monto c/IVA</th>
                                <th className="py-2 pr-2">Vendedor</th>
                                <th className="py-2 pr-2">Pagado detectado</th>
                                <th className="py-2 pr-2">Descargo</th>
                            </tr>
                        </thead>
                        <tbody>
                            {visiblePaidRows.map((r) => (
                                <tr key={r.id} className="border-b last:border-0 align-top">
                                    <td className="py-2 pr-2">{r.client_name}</td>
                                    <td className="py-2 pr-2">{r.client_rut || '-'}</td>
                                    <td className="py-2 pr-2">{r.document_number}</td>
                                    <td className="py-2 pr-2 whitespace-nowrap">{formatShortDate(r.due_date)}</td>
                                    <td className="py-2 pr-2 font-bold">${Number(r.amount || 0).toLocaleString('es-CL')}</td>
                                    <td className="py-2 pr-2 text-xs text-gray-600">{r.seller_name || r.seller_email || '-'}</td>
                                    <td className="py-2 pr-2 text-xs text-gray-600 whitespace-nowrap">{formatShortDate(r.paid_detected_at)}</td>
                                    <td className="py-2 pr-2 text-xs text-gray-600 min-w-[240px]">
                                        <div className="space-y-2">
                                            <span className="block">{r.seller_comment || '-'}</span>
                                            <button
                                                onClick={() => setProofViewerRow(r)}
                                                disabled={getRowProofs(r).length === 0}
                                                className="px-2 py-1.5 rounded-lg border border-gray-200 text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                                            >
                                                <Eye size={12} />
                                                {getRowProofs(r).length > 0 ? `Ver comprobantes (${getRowProofs(r).length})` : 'Sin comprobantes'}
                                            </button>
                                        </div>
                                    </td>
                                </tr>
                            ))}
                            {filteredPaidRows.length === 0 && <tr><td colSpan={8} className="py-6 text-center text-gray-500">Sin historial pagado todavía.</td></tr>}
                        </tbody>
                    </table>
                    </div>
                    </div>
                    <ShowMoreButton
                        shown={visiblePaidRows.length}
                        total={filteredPaidRows.length}
                        onShowMore={() => setPaidVisibleCount((count) => count + PAID_LIST_STEP)}
                    />
                </div>
            </div>
        </div>

        <ClientFormModal
            isOpen={Boolean(clientCreationContext)}
            onClose={() => setClientCreationContext(null)}
            title="Crear cliente desde cobranza"
            persistenceKey="collections-create-client"
            initialData={clientCreationContext ? {
                name: clientCreationContext.row.client_name || '',
                rut: clientCreationContext.row.client_rut || '',
                phone: '',
                email: '',
                address: '',
                office: '',
                comuna: '',
                notes: 'Creado desde módulo de cobranzas'
            } : null}
            onSave={handleCreateClientFromCollection}
        />
        {proofViewerRow && (
            <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm sm:p-4 flex items-end sm:items-center justify-center">
                <div className="w-full max-w-2xl bg-white rounded-t-[2rem] sm:rounded-3xl border shadow-2xl overflow-hidden flex flex-col max-h-[92dvh] sm:max-h-none">
                    <div className="px-5 sm:px-6 py-4 border-b flex items-center justify-between gap-3 sm:gap-4">
                        <div className="min-w-0">
                            <h3 className="text-base sm:text-lg font-black text-gray-900">Comprobantes de pago</h3>
                            <p className="text-sm text-gray-500 break-words">{proofViewerRow.client_name} • {proofViewerRow.document_number}</p>
                        </div>
                        <button
                            onClick={() => setProofViewerRow(null)}
                            className="shrink-0 px-3 py-2 rounded-xl border border-gray-200 text-sm font-bold text-gray-700"
                        >
                            Cerrar
                        </button>
                    </div>
                    <div className="p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:p-6 space-y-3 flex-1 min-h-0 sm:max-h-[70vh] overflow-y-auto overscroll-contain">
                        {getRowProofs(proofViewerRow).map((proof) => (
                            <div key={proof.id || proof.storage_path} className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 p-4 rounded-2xl border">
                                <div className="min-w-0">
                                    <p className="font-bold text-gray-900 break-all">{proof.file_name || 'Comprobante'}</p>
                                    <p className="text-xs text-gray-500">
                                        Subido: {formatShortDate(proof.uploaded_at)} {proof.uploaded_at ? new Date(proof.uploaded_at).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' }) : ''}
                                    </p>
                                </div>
                                <button
                                    onClick={() => openCollectionProof(proof)}
                                    disabled={proofOpeningId === (proof.id || proof.storage_path)}
                                    className="px-3 py-2 rounded-xl border border-gray-200 text-sm font-bold text-gray-700 inline-flex items-center justify-center gap-2 disabled:opacity-50"
                                >
                                    <Eye size={14} />
                                    {proofOpeningId === (proof.id || proof.storage_path) ? 'Abriendo...' : 'Abrir'}
                                </button>
                            </div>
                        ))}
                        {getRowProofs(proofViewerRow).length === 0 && (
                            <p className="text-sm text-gray-500">Este documento todavía no tiene comprobantes adjuntos.</p>
                        )}
                    </div>
                </div>
            </div>
        )}
        <CollectionClientDetailModal
            isOpen={Boolean(selectedClientSummary)}
            onClose={() => {
                setSelectedClientSummary(null);
                setClientDetailError(null);
                setClientDetailDebtSnapshot(null);
                setClientDetailCrmSnapshot(null);
                setClientDetailLoading(false);
            }}
            clientSummary={selectedClientSummary}
            debtSnapshot={clientDetailDebtSnapshot}
            crmSnapshot={clientDetailCrmSnapshot}
            loading={clientDetailLoading}
            error={clientDetailError}
        />
        <input
            ref={proofInputRef}
            type="file"
            accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.heif"
            multiple
            className="hidden"
            onChange={handleProofFileChange}
        />
        </>
    );
};

export default Collections;
