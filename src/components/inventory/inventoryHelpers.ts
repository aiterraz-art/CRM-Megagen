/**
 * Tipos, constantes y calculos de la pantalla de Inventario.
 *
 * Viven aparte de pages/Inventory.tsx para que el componente quede enfocado en estado y
 * pantalla, y para poder probarlos sin montar React (ver inventoryHelpers.test.ts).
 */
import { Database } from '../../types/supabase';

export type InventoryItem = Database['public']['Tables']['inventory']['Row'] & { sku?: string | null };
export type SupplierRow = Database['public']['Tables']['suppliers']['Row'];
export type InventoryMovement = Database['public']['Tables']['inventory_movements']['Row'] & {
    inventory?: Pick<InventoryItem, 'id' | 'sku' | 'name' | 'category'> | null;
    profile?: { full_name?: string | null; email?: string | null } | null;
};
export type RotationMetric = Database['public']['Functions']['get_inventory_rotation_metrics']['Returns'][number];
export type ImportType = 'stock' | 'pricing';
export type InventoryTab = 'stock' | 'rotation' | 'movements';
export type ImportableShipment = Pick<Database['public']['Tables']['inbound_shipments']['Row'], 'id' | 'supplier_name' | 'status' | 'eta_date'>;
export type ImportableShipmentItem = Pick<Database['public']['Tables']['inbound_shipment_items']['Row'], 'id' | 'shipment_id' | 'product_id' | 'product_name_snapshot' | 'sku_snapshot' | 'qty'>;
export const MOVEMENTS_PAGE_SIZE = 100;

export const MOVEMENT_REASON_OPTIONS = [
    { value: 'stock_count', label: 'Conteo de stock' },
    { value: 'correction', label: 'Corrección' },
    { value: 'damage', label: 'Merma / daño' },
    { value: 'sample_use', label: 'Muestra / uso interno' },
    { value: 'other', label: 'Otro' }
];

export type NewProductForm = ReturnType<typeof createEmptyNewProduct>;

export const createEmptyNewProduct = () => ({
    sku: '',
    name: '',
    price: 0,
    stock_qty: 0,
    category: 'General',
    supplier_id: '',
    allow_sale_without_stock: false
});


export const normalizeHeader = (value: string) =>
    value
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]/g, '');

export const normalizeSku = (value: unknown) =>
    String(value || '')
        .trim()
        .replace(/^'+/, '')
        .toUpperCase();

export const parseImportedPrice = (value: unknown) => {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? Math.max(0, value) : NaN;
    }

    const raw = String(value ?? '').trim();
    if (!raw) return NaN;

    const cleaned = raw
        .replace(/\s+/g, '')
        .replace(/[^\d,.-]/g, '');

    if (!cleaned) return NaN;

    if (/^-?\d+$/.test(cleaned)) {
        return Math.max(0, Number(cleaned));
    }

    const lastDot = cleaned.lastIndexOf('.');
    const lastComma = cleaned.lastIndexOf(',');
    const lastSeparator = Math.max(lastDot, lastComma);

    if (lastSeparator >= 0) {
        const decimals = cleaned.length - lastSeparator - 1;

        if (decimals === 0 || decimals === 3) {
            const integerLike = Number(cleaned.replace(/[.,]/g, ''));
            return Number.isFinite(integerLike) ? Math.max(0, integerLike) : NaN;
        }

        const normalized =
            lastComma > lastDot
                ? cleaned.replace(/\./g, '').replace(',', '.')
                : cleaned.replace(/,/g, '');

        const decimalLike = Number(normalized);
        if (Number.isFinite(decimalLike)) {
            return Math.max(0, decimalLike);
        }
    }

    const digitsOnly = Number(cleaned.replace(/[^\d-]/g, ''));
    return Number.isFinite(digitsOnly) ? Math.max(0, digitsOnly) : NaN;
};

export const getValueByAliases = (row: Record<string, unknown>, aliases: string[]) => {
    const normalizedAliases = aliases.map(normalizeHeader);
    for (const [key, value] of Object.entries(row)) {
        const normalizedKey = normalizeHeader(key);
        if (normalizedAliases.some((alias) => normalizedKey.includes(alias))) {
            return value;
        }
    }
    return null;
};

export const getValueByExactAliases = (row: Record<string, unknown>, aliases: string[]) => {
    const normalizedAliases = new Set(aliases.map(normalizeHeader));
    for (const [key, value] of Object.entries(row)) {
        if (normalizedAliases.has(normalizeHeader(key))) {
            return value;
        }
    }
    return null;
};

export const formatDate = (value?: string | null) => {
    if (!value) return 'Sin fecha';
    return new Date(value).toLocaleDateString('es-CL', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric'
    });
};

export const formatDateTime = (value?: string | null) => {
    if (!value) return 'Sin registro';
    return new Date(value).toLocaleString('es-CL', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    });
};

export const formatCurrency = (value: number | null | undefined) =>
    new Intl.NumberFormat('es-CL', {
        style: 'currency',
        currency: 'CLP',
        minimumFractionDigits: 0,
        maximumFractionDigits: 0
    }).format(Number(value || 0));

export const getMovementOriginLabel = (movement: InventoryMovement) => {
    if (movement.shipment_id) return 'Embarque';
    if (movement.order_id) return 'Venta';
    if (movement.source_table === 'inventory_stock_import') return 'Importación masiva';
    if (movement.source_table === 'inventory_manual_receipt') return 'Ingreso manual';
    return 'Ajuste';
};

export const getMovementUserLabel = (movement: InventoryMovement) => {
    if (movement.profile?.full_name?.trim()) return movement.profile.full_name.trim();
    if (movement.profile?.email) return movement.profile.email.split('@')[0];
    return 'Sistema';
};

export const getProfileMovementLabel = (profileRow: { full_name?: string | null; email?: string | null }) => {
    if (profileRow.full_name?.trim()) return profileRow.full_name.trim();
    if (profileRow.email) return profileRow.email.split('@')[0];
    return 'Sistema';
};

export const isMissingBackendFeatureError = (error: any) => {
    const message = String(error?.message || error || '').toLowerCase();
    return (
        message.includes('does not exist') ||
        message.includes('could not find the function') ||
        message.includes('schema cache') ||
        message.includes('inventory_movements') ||
        message.includes('supplier_id') ||
        message.includes('allow_sale_without_stock') ||
        message.includes('suppliers') ||
        message.includes('target_coverage_days') ||
        message.includes('last_stock_reviewed') ||
        message.includes('min_stock_alert')
    );
};

export const getRotationAlertClass = (alertLevel: RotationMetric['alert_level']) => (
    alertLevel === 'critical'
        ? 'border-rose-200 bg-rose-50 text-rose-700'
        : alertLevel === 'low'
            ? 'border-amber-200 bg-amber-50 text-amber-700'
        : alertLevel === 'warning'
                ? 'border-indigo-200 bg-indigo-50 text-indigo-700'
                : 'border-emerald-200 bg-emerald-50 text-emerald-700'
);

export type SupplierPlanParams = {
    /** Hay un proveedor elegido: se usan los parametros del plan en vez de los de cada producto. */
    enabled: boolean;
    coverageDays: number;
    leadTimeDays: number;
    safetyDays: number;
};

/** Convierte lo escrito en los campos del plan en dias enteros validos. */
export const parseSupplierPlanDays = (coverage: string, leadTime: string, safety: string) => ({
    coverageDays: Math.max(1, Math.trunc(Number(coverage || 0)) || 30),
    leadTimeDays: Math.max(0, Math.trunc(Number(leadTime || 0)) || 0),
    safetyDays: Math.max(0, Math.trunc(Number(safety || 0)) || 0),
});

/**
 * Calcula, para un producto, el stock objetivo y la cantidad sugerida a comprar.
 *
 * Sin plan de proveedor se respeta la cobertura propia del producto y la sugerencia que
 * calcula la base. Con plan, el objetivo es la venta diaria por (cobertura + lead time +
 * seguridad), nunca menor que el minimo configurado.
 */
export const buildRotationPlanRow = (
    metric: RotationMetric,
    item: InventoryItem | null,
    supplier: SupplierRow | null,
    plan: SupplierPlanParams,
) => {
    const avgDailySales = Math.max(Number(metric.avg_daily_sales || 0), 0);
    const productCoverageDays = Math.max(1, Math.trunc(Number(metric.target_coverage_days || 30)));
    const planningCoverageDays = plan.enabled ? plan.coverageDays : productCoverageDays;
    const planningLeadTimeDays = plan.enabled ? plan.leadTimeDays : 0;
    const planningSafetyDays = plan.enabled ? plan.safetyDays : 0;
    const planningTargetDays = planningCoverageDays + planningLeadTimeDays + planningSafetyDays;
    const planningTargetStock = Math.max(
        Math.max(0, metric.min_stock_alert || 0),
        Math.ceil(avgDailySales * planningTargetDays)
    );
    const planningSuggestedQty = Math.max(0, planningTargetStock - Math.max(0, metric.stock_qty || 0));
    const displayedSuggestedQty = plan.enabled ? planningSuggestedQty : Math.max(0, metric.suggested_reorder_qty || 0);
    const displayedObjectiveDays = plan.enabled ? planningCoverageDays : productCoverageDays;

    return {
        metric,
        item,
        supplier,
        supplierName: supplier?.name || 'Sin proveedor',
        avgDailySales,
        planningCoverageDays,
        planningLeadTimeDays,
        planningSafetyDays,
        planningTargetDays,
        planningTargetStock,
        planningSuggestedQty,
        displayedSuggestedQty,
        displayedObjectiveDays,
        estimatedLineCost: displayedSuggestedQty * Math.max(0, Number(item?.price || 0))
    };
};

// --- Importación masiva de stock (lote + vista previa) ---------------------------------

export const STOCK_IMPORT_BUCKET = 'inventory-imports';

export type StockImportItem = { sku: string; name: string; stock_qty: number };

/** Producto del archivo que tuvo ventas o anulaciones después de la hora de corte. */
export type StockImportSaleAfterSnapshot = {
    sku: string;
    name: string;
    file_qty: number;
    current_stock: number;
    sold_qty: number;
    returned_qty: number;
    /** Ventas menos anulaciones; es lo que se descuenta si se elige descontar. */
    net_qty: number;
    folios: string[] | null;
};

export type StockImportPreview = {
    processed_count: number;
    new_count: number;
    increase_count: number;
    decrease_count: number;
    unchanged_count: number;
    unlisted_zeroed_count: number;
    sales_after_snapshot: StockImportSaleAfterSnapshot[];
};

export const isStockImportMovement = (movement: Pick<InventoryMovement, 'source_table' | 'source_id'>) =>
    movement.source_table === 'inventory_stock_import' && Boolean(movement.source_id);

/** Fecha en el formato que espera un <input type="datetime-local"> (hora local). */
export const toDateTimeLocalValue = (date: Date) => {
    if (Number.isNaN(date.getTime())) return '';
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/** Convierte el valor de un datetime-local (hora local) a ISO, o null si está vacío o es inválido. */
export const dateTimeLocalToIso = (value: string) => {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/** Ruta en Storage del archivo original: stock/<usuario>/<fecha>_<nombre limpio>. */
export const buildStockImportFilePath = (userId: string, fileName: string, now: Date = new Date()) => {
    const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const cleanName = fileName
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^A-Za-z0-9._-]+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(-120) || 'archivo';
    return `stock/${userId}/${stamp}_${cleanName}`;
};

/** Stock que quedaría para un producto con ventas posteriores al corte. */
export const getStockAfterImport = (row: Pick<StockImportSaleAfterSnapshot, 'file_qty' | 'net_qty'>, deduct: boolean) =>
    deduct ? Math.max(row.file_qty - row.net_qty, 0) : row.file_qty;
