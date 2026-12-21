import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import {
    MOVEMENT_REASON_OPTIONS,
    formatDate,
    type ImportableShipment,
    type ImportableShipmentItem,
    type InventoryItem,
    type SupplierRow,
} from './inventoryHelpers';

/**
 * Ventanas de edicion de un producto del inventario (proveedor, politica de stock, ajuste,
 * minimo, cobertura e ingreso manual). Comparten el mismo marco; el estado y el guardado
 * siguen en pages/Inventory.tsx.
 */

type ModalShellProps = {
    /** Capa z del overlay: cada ventana conserva la suya para no cambiar el apilamiento. */
    zIndexClass: string;
    widthClass: string;
    headerClass: string;
    eyebrowClass: string;
    eyebrow: string;
    title: string | null;
    onClose: () => void;
    children: ReactNode;
};

export const ModalShell = ({ zIndexClass, widthClass, headerClass, eyebrowClass, eyebrow, title, onClose, children }: ModalShellProps) => (
    <div className={`fixed inset-0 ${zIndexClass} flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4`}>
        <div className={`flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[2rem] bg-white shadow-2xl ${widthClass} sm:rounded-3xl`}>
            <div className={`flex shrink-0 items-center justify-between gap-3 ${headerClass} p-5 text-white sm:p-6`}>
                <div>
                    <p className={`text-[11px] font-black uppercase tracking-[0.3em] ${eyebrowClass}`}>{eyebrow}</p>
                    <h3 className="text-lg font-black sm:text-xl">{title}</h3>
                </div>
                <button onClick={onClose} className="rounded-full p-2 transition-all hover:bg-white/20" aria-label="Cerrar">
                    <X size={18} />
                </button>
            </div>
            <div className="space-y-5 overflow-y-auto overscroll-contain p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:p-6">
                {children}
            </div>
        </div>
    </div>
);

type ModalActionsProps = {
    onCancel: () => void;
    onSave: () => void;
    saving: boolean;
    disabled?: boolean;
    saveLabel: string;
    saveClass: string;
};

const ModalActions = ({ onCancel, onSave, saving, disabled = false, saveLabel, saveClass }: ModalActionsProps) => (
    <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <button onClick={onCancel} className="rounded-2xl border border-slate-200 px-5 py-3 font-black text-slate-700">
            Cancelar
        </button>
        <button onClick={onSave} disabled={saving || disabled} className={`rounded-2xl px-5 py-3 font-black text-white shadow-lg disabled:opacity-60 ${saveClass}`}>
            {saving ? 'Guardando...' : saveLabel}
        </button>
    </div>
);

type BaseModalProps = {
    item: InventoryItem;
    saving: boolean;
    onClose: () => void;
    onSave: () => void;
};

export const SupplierAssignmentModal = ({
    item,
    saving,
    onClose,
    onSave,
    value,
    onChange,
    suppliers,
}: BaseModalProps & { value: string; onChange: (value: string) => void; suppliers: SupplierRow[] }) => (
    <ModalShell zIndexClass="z-[2005]" widthClass="sm:max-w-md" headerClass="bg-cyan-600" eyebrowClass="text-cyan-100" eyebrow="Proveedor del Producto" title={item.name} onClose={onClose}>
        <div className="rounded-2xl border border-slate-100 bg-slate-50 p-4">
            <p className="text-sm font-bold text-slate-800">SKU: {item.sku || 'SIN-SKU'}</p>
            <p className="mt-1 text-xs text-slate-500">Asigna el proveedor principal para filtrar productos al crear órdenes de compra.</p>
        </div>
        <div>
            <label className="mb-2 block text-xs font-black uppercase tracking-[0.2em] text-slate-400">Proveedor asignado</label>
            <select
                value={value}
                onChange={(event) => onChange(event.target.value)}
                className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-4 font-bold text-slate-800 outline-none focus:border-cyan-300"
            >
                <option value="">Sin proveedor asignado</option>
                {suppliers.map((supplier) => (
                    <option key={supplier.id} value={supplier.id}>
                        {supplier.name}
                    </option>
                ))}
            </select>
        </div>
        <ModalActions onCancel={onClose} onSave={onSave} saving={saving} saveLabel="Guardar proveedor" saveClass="bg-cyan-600 shadow-cyan-100" />
    </ModalShell>
);

export const StockPolicyModal = ({
    item,
    saving,
    onClose,
    onSave,
    allowWithoutStock,
    onChange,
}: BaseModalProps & { allowWithoutStock: boolean; onChange: (value: boolean) => void }) => (
    <ModalShell zIndexClass="z-[2006]" widthClass="sm:max-w-md" headerClass="bg-violet-600" eyebrowClass="text-violet-100" eyebrow="Política de Stock" title={item.name} onClose={onClose}>
        <div className="rounded-2xl border border-slate-100 bg-slate-50 p-4">
            <p className="text-sm font-bold text-slate-800">SKU: {item.sku || 'SIN-SKU'}</p>
            <p className="mt-1 text-xs text-slate-500">
                Define si este producto puede convertirse a pedido aunque el stock actual no alcance. Si lo permites, el stock podrá quedar negativo.
            </p>
        </div>
        <label className="flex items-start gap-3 rounded-2xl border border-violet-100 bg-violet-50 px-4 py-4">
            <input
                type="checkbox"
                checked={allowWithoutStock}
                onChange={(event) => onChange(event.target.checked)}
                className="mt-1 h-4 w-4 rounded border-violet-300 text-violet-600 focus:ring-violet-500"
            />
            <div>
                <p className="text-sm font-black text-violet-900">Permitir pedido sin stock</p>
                <p className="mt-1 text-xs font-medium text-violet-700">
                    Úsalo solo en productos que deban poder venderse bajo pedido o con reposición posterior.
                </p>
            </div>
        </label>
        <ModalActions onCancel={onClose} onSave={onSave} saving={saving} saveLabel="Guardar política" saveClass="bg-violet-600 shadow-violet-100" />
    </ModalShell>
);

export const StockAdjustmentModal = ({
    item,
    saving,
    onClose,
    onSave,
    stockValue,
    onStockChange,
    reasonCode,
    onReasonCodeChange,
    reasonNote,
    onReasonNoteChange,
}: BaseModalProps & {
    stockValue: string;
    onStockChange: (value: string) => void;
    reasonCode: string;
    onReasonCodeChange: (value: string) => void;
    reasonNote: string;
    onReasonNoteChange: (value: string) => void;
}) => (
    <ModalShell zIndexClass="z-[2010]" widthClass="sm:max-w-lg" headerClass="bg-slate-900" eyebrowClass="text-indigo-300" eyebrow="Ajuste Manual" title={item.name} onClose={onClose}>
        <div className="rounded-2xl border border-slate-100 bg-slate-50 p-4">
            <p className="text-sm font-bold text-slate-800">Stock actual: {item.stock_qty || 0} uds</p>
            <p className="mt-1 text-xs text-slate-500">SKU {item.sku || 'SIN-SKU'} · Deja trazabilidad con motivo obligatorio.</p>
        </div>
        <div>
            <label className="mb-2 block text-xs font-black uppercase tracking-[0.2em] text-slate-400">Nuevo stock</label>
            <input
                type="number"
                min="0"
                step="1"
                value={stockValue}
                onChange={(event) => onStockChange(event.target.value)}
                className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-4 font-bold text-slate-800 outline-none focus:border-indigo-300"
            />
        </div>
        <div>
            <label className="mb-2 block text-xs font-black uppercase tracking-[0.2em] text-slate-400">Motivo</label>
            <select
                value={reasonCode}
                onChange={(event) => onReasonCodeChange(event.target.value)}
                className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-4 font-bold text-slate-800 outline-none focus:border-indigo-300"
            >
                {MOVEMENT_REASON_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                ))}
            </select>
        </div>
        <div>
            <label className="mb-2 block text-xs font-black uppercase tracking-[0.2em] text-slate-400">Comentario</label>
            <textarea
                rows={4}
                value={reasonNote}
                onChange={(event) => onReasonNoteChange(event.target.value)}
                placeholder="Opcional. Ej: conteo físico de bodega, corrección post venta, merma detectada..."
                className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-4 font-medium text-slate-700 outline-none focus:border-indigo-300"
            />
        </div>
        <div className="rounded-2xl border border-indigo-100 bg-indigo-50 p-4 text-sm font-medium text-indigo-700">
            Diferencia: {Math.max(0, Math.trunc(Number(stockValue || 0))) - (item.stock_qty || 0)} uds
        </div>
        <ModalActions onCancel={onClose} onSave={onSave} saving={saving} saveLabel="Guardar ajuste" saveClass="bg-indigo-600 shadow-indigo-100" />
    </ModalShell>
);

export const MinStockModal = ({
    item,
    saving,
    onClose,
    onSave,
    value,
    onChange,
}: BaseModalProps & { value: string; onChange: (value: string) => void }) => (
    <ModalShell zIndexClass="z-[2015]" widthClass="sm:max-w-md" headerClass="bg-slate-900" eyebrowClass="text-amber-300" eyebrow="Mínimo Operativo" title={item.name} onClose={onClose}>
        <div>
            <label className="mb-2 block text-xs font-black uppercase tracking-[0.2em] text-slate-400">Nuevo mínimo</label>
            <input
                type="number"
                min="0"
                step="1"
                value={value}
                onChange={(event) => onChange(event.target.value)}
                className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-4 font-bold text-slate-800 outline-none focus:border-indigo-300"
            />
        </div>
        <ModalActions onCancel={onClose} onSave={onSave} saving={saving} saveLabel="Guardar mínimo" saveClass="bg-amber-500 shadow-amber-100" />
    </ModalShell>
);

export const CoverageTargetModal = ({
    item,
    saving,
    onClose,
    onSave,
    value,
    onChange,
}: BaseModalProps & { value: string; onChange: (value: string) => void }) => (
    <ModalShell zIndexClass="z-[2017]" widthClass="sm:max-w-md" headerClass="bg-indigo-600" eyebrowClass="text-indigo-100" eyebrow="Cobertura Objetivo" title={item.name} onClose={onClose}>
        <div className="rounded-2xl border border-indigo-100 bg-indigo-50 p-4">
            <p className="text-sm font-bold text-indigo-900">SKU: {item.sku || 'SIN-SKU'}</p>
            <p className="mt-1 text-xs text-indigo-700">
                Define cuántos días de stock quieres cubrir para este producto. El sugerido de compra se recalcula usando este valor junto al promedio de venta.
            </p>
        </div>
        <div>
            <label className="mb-2 block text-xs font-black uppercase tracking-[0.2em] text-slate-400">Días objetivo de cobertura</label>
            <input
                type="number"
                min="1"
                step="1"
                value={value}
                onChange={(event) => onChange(event.target.value)}
                className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-4 font-bold text-slate-800 outline-none focus:border-indigo-300"
            />
        </div>
        <ModalActions onCancel={onClose} onSave={onSave} saving={saving} saveLabel="Guardar cobertura" saveClass="bg-indigo-600 shadow-indigo-100" />
    </ModalShell>
);

export const StockReceiptModal = ({
    item,
    saving,
    onClose,
    onSave,
    qty,
    onQtyChange,
    shipmentId,
    onShipmentChange,
    shipmentItemId,
    onShipmentItemChange,
    note,
    onNoteChange,
    shipments,
    shipmentItems,
    loadingSources,
}: BaseModalProps & {
    qty: string;
    onQtyChange: (value: string) => void;
    shipmentId: string;
    /** Al cambiar de embarque se debe limpiar la linea elegida. */
    onShipmentChange: (value: string) => void;
    shipmentItemId: string;
    onShipmentItemChange: (value: string) => void;
    note: string;
    onNoteChange: (value: string) => void;
    shipments: ImportableShipment[];
    /** Lineas del embarque elegido. */
    shipmentItems: ImportableShipmentItem[];
    loadingSources: boolean;
}) => (
    <ModalShell zIndexClass="z-[2020]" widthClass="sm:max-w-2xl" headerClass="bg-emerald-600" eyebrowClass="text-emerald-100" eyebrow="Ingreso Manual" title={item.name} onClose={onClose}>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
                <label className="mb-2 block text-xs font-black uppercase tracking-[0.2em] text-slate-400">Cantidad a ingresar</label>
                <input
                    type="number"
                    min="1"
                    step="1"
                    value={qty}
                    onChange={(event) => onQtyChange(event.target.value)}
                    className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-4 font-bold text-slate-800 outline-none focus:border-emerald-300"
                />
            </div>
            <div>
                <label className="mb-2 block text-xs font-black uppercase tracking-[0.2em] text-slate-400">Embarque vinculado (opcional)</label>
                <select
                    value={shipmentId}
                    onChange={(event) => onShipmentChange(event.target.value)}
                    disabled={loadingSources}
                    className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-4 font-bold text-slate-800 outline-none focus:border-emerald-300"
                >
                    <option value="">Sin embarque</option>
                    {shipments.map((shipment) => (
                        <option key={shipment.id} value={shipment.id}>
                            {shipment.supplier_name} · {shipment.status} · ETA {formatDate(shipment.eta_date)}
                        </option>
                    ))}
                </select>
            </div>
        </div>

        {shipmentId && (
            <div>
                <label className="mb-2 block text-xs font-black uppercase tracking-[0.2em] text-slate-400">Línea del embarque</label>
                <select
                    value={shipmentItemId}
                    onChange={(event) => onShipmentItemChange(event.target.value)}
                    className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-4 font-bold text-slate-800 outline-none focus:border-emerald-300"
                >
                    <option value="">Selecciona la línea correspondiente</option>
                    {shipmentItems.map((shipmentItem) => (
                        <option key={shipmentItem.id} value={shipmentItem.id}>
                            {(shipmentItem.sku_snapshot || 'SIN-SKU')} · {shipmentItem.product_name_snapshot} · {shipmentItem.qty} uds
                        </option>
                    ))}
                </select>
            </div>
        )}

        <div>
            <label className="mb-2 block text-xs font-black uppercase tracking-[0.2em] text-slate-400">Observación</label>
            <textarea
                rows={4}
                value={note}
                onChange={(event) => onNoteChange(event.target.value)}
                placeholder="Opcional. Ej: ingreso parcial de embarque, recepción manual por ajuste físico, etc."
                className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-4 font-medium text-slate-700 outline-none focus:border-emerald-300"
            />
        </div>

        <div className="rounded-2xl border border-emerald-100 bg-emerald-50 p-4 text-sm font-medium text-emerald-700">
            Este ingreso sumará stock sin depender del cambio de estado del embarque. El embarque sigue sin mover stock automáticamente.
        </div>

        <ModalActions
            onCancel={onClose}
            onSave={onSave}
            saving={saving}
            disabled={loadingSources || (shipmentId !== '' && shipmentItemId === '')}
            saveLabel="Registrar ingreso"
            saveClass="bg-emerald-600 shadow-emerald-100"
        />
    </ModalShell>
);
