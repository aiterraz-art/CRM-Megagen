import { AlertTriangle, FileSpreadsheet } from 'lucide-react';
import { ModalShell } from './InventoryItemModals';
import { getStockAfterImport, type StockImportPreview } from './inventoryHelpers';

type StockImportPreviewModalProps = {
    fileName: string;
    preview: StockImportPreview | null;
    loading: boolean;
    error: string;
    /** Hora de corte del archivo, en formato datetime-local. */
    snapshotValue: string;
    onSnapshotChange: (value: string) => void;
    deduct: boolean;
    onDeductChange: (value: boolean) => void;
    confirming: boolean;
    onCancel: () => void;
    onConfirm: () => void;
};

const SummaryTile = ({ label, value, tone }: { label: string; value: number; tone: string }) => (
    <div className="rounded-2xl border border-slate-100 bg-slate-50 px-3 py-3 text-center">
        <p className="text-[10px] font-black uppercase tracking-wide text-slate-400">{label}</p>
        <p className={`mt-1 text-xl font-black ${tone}`}>{value}</p>
    </div>
);

/**
 * Vista previa de la importación masiva de stock. Antes de reemplazar el stock muestra
 * cuántos productos cambian y cuáles tuvieron ventas después de la hora en que se sacó
 * el archivo, porque esas ventas no están reflejadas en él.
 */
const StockImportPreviewModal = ({
    fileName,
    preview,
    loading,
    error,
    snapshotValue,
    onSnapshotChange,
    deduct,
    onDeductChange,
    confirming,
    onCancel,
    onConfirm,
}: StockImportPreviewModalProps) => {
    const salesAfter = preview?.sales_after_snapshot || [];
    const hasSalesAfter = salesAfter.length > 0;

    return (
        <ModalShell
            zIndexClass="z-[2010]"
            widthClass="sm:max-w-3xl"
            headerClass="bg-indigo-600"
            eyebrowClass="text-indigo-100"
            eyebrow="Importación de stock"
            title="Revisa antes de cargar"
            onClose={confirming ? () => undefined : onCancel}
        >
            <div className="flex items-start gap-3 rounded-2xl border border-slate-100 bg-slate-50 p-4">
                <FileSpreadsheet className="mt-0.5 shrink-0 text-indigo-600" size={20} />
                <div className="min-w-0">
                    <p className="break-words text-sm font-black text-slate-800">{fileName}</p>
                    <p className="mt-1 text-xs text-slate-500">
                        El stock de cada producto se reemplaza por la cantidad del archivo. El archivo queda guardado junto a los movimientos.
                    </p>
                </div>
            </div>

            <div>
                <label htmlFor="stock-import-snapshot" className="mb-2 block text-xs font-black uppercase tracking-[0.2em] text-slate-400">
                    ¿A qué hora se sacó el stock de este archivo?
                </label>
                <input
                    id="stock-import-snapshot"
                    type="datetime-local"
                    value={snapshotValue}
                    onChange={(event) => onSnapshotChange(event.target.value)}
                    disabled={confirming}
                    className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 font-bold text-slate-800 outline-none focus:border-indigo-300"
                />
                <p className="mt-2 text-xs text-slate-500">
                    Viene prellenada con la fecha en que se guardó el archivo. Corrígela si lo exportaste antes.
                </p>
            </div>

            {error ? (
                <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm font-bold text-rose-700">{error}</div>
            ) : loading || !preview ? (
                <div className="space-y-3">
                    {[1, 2].map((index) => <div key={index} className="h-14 animate-pulse rounded-xl bg-slate-50" />)}
                </div>
            ) : (
                <>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                        <SummaryTile label="En archivo" value={preview.processed_count} tone="text-slate-900" />
                        <SummaryTile label="Suben" value={preview.increase_count} tone="text-emerald-600" />
                        <SummaryTile label="Bajan" value={preview.decrease_count} tone="text-rose-600" />
                        <SummaryTile label="Nuevos" value={preview.new_count} tone="text-indigo-600" />
                        <SummaryTile label="Quedan en 0" value={preview.unlisted_zeroed_count} tone="text-amber-600" />
                    </div>
                    {preview.unlisted_zeroed_count > 0 && (
                        <p className="text-xs text-slate-500">
                            "Quedan en 0": productos con stock en el CRM que no vienen en el archivo.
                        </p>
                    )}

                    {hasSalesAfter ? (
                        <div className="space-y-3">
                            <div className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4">
                                <AlertTriangle className="mt-0.5 shrink-0 text-amber-600" size={20} />
                                <p className="text-sm text-amber-900">
                                    <span className="font-black">{salesAfter.length} producto(s) tuvieron ventas después de la hora de corte.</span>{' '}
                                    Si el archivo no las tiene descontadas, al cargarlo esas unidades volverían a aparecer en stock.
                                </p>
                            </div>

                            <div className="overflow-x-auto rounded-2xl border border-slate-100">
                                <table className="w-full text-left text-sm">
                                    <thead className="bg-slate-50/70 text-[10px] font-black uppercase tracking-widest text-slate-400">
                                        <tr>
                                            <th className="px-3 py-3">Producto</th>
                                            <th className="px-3 py-3 text-center">Archivo</th>
                                            <th className="px-3 py-3 text-center">Vendido después</th>
                                            <th className="px-3 py-3 text-center">Pedidos</th>
                                            <th className="px-3 py-3 text-center">Quedará</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                        {salesAfter.map((row) => (
                                            <tr key={row.sku}>
                                                <td className="px-3 py-3">
                                                    <p className="font-black text-slate-900">{row.sku}</p>
                                                    <p className="text-xs text-slate-500">{row.name}</p>
                                                </td>
                                                <td className="px-3 py-3 text-center font-bold text-slate-700">{row.file_qty}</td>
                                                <td className="px-3 py-3 text-center font-bold text-rose-600">
                                                    {row.net_qty}
                                                    {row.returned_qty > 0 && (
                                                        <span className="block text-[10px] font-bold text-slate-400">
                                                            {row.sold_qty} vend. − {row.returned_qty} anul.
                                                        </span>
                                                    )}
                                                </td>
                                                <td className="px-3 py-3 text-center text-xs font-bold text-slate-500">
                                                    {(row.folios || []).map((folio) => `#${folio}`).join(', ') || '—'}
                                                </td>
                                                <td className="px-3 py-3 text-center font-black text-slate-900">{getStockAfterImport(row, deduct)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>

                            <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-slate-200 p-4">
                                <input
                                    type="checkbox"
                                    checked={deduct}
                                    onChange={(event) => onDeductChange(event.target.checked)}
                                    disabled={confirming}
                                    className="mt-1 h-4 w-4"
                                />
                                <span className="text-sm text-slate-700">
                                    <span className="font-black">Descontar estas ventas de la cantidad del archivo.</span>{' '}
                                    Márcalo si el archivo se sacó antes de esas ventas y no las incluye. Si el sistema de origen ya las había descontado, déjalo sin marcar.
                                </span>
                            </label>
                        </div>
                    ) : (
                        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-bold text-emerald-800">
                            {snapshotValue
                                ? 'Ningún producto del archivo tuvo ventas después de la hora de corte.'
                                : 'Indica la hora de corte para revisar ventas posteriores.'}
                        </div>
                    )}
                </>
            )}

            <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                <button onClick={onCancel} disabled={confirming} className="rounded-2xl border border-slate-200 px-5 py-3 font-black text-slate-700 disabled:opacity-60">
                    Cancelar
                </button>
                <button
                    onClick={onConfirm}
                    disabled={confirming || loading || !preview || Boolean(error)}
                    className="rounded-2xl bg-indigo-600 px-5 py-3 font-black text-white shadow-lg shadow-indigo-100 disabled:opacity-60"
                >
                    {confirming ? 'Importando...' : 'Confirmar importación'}
                </button>
            </div>
        </ModalShell>
    );
};

export default StockImportPreviewModal;
