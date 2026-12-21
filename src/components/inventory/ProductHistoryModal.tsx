import { ClipboardList, Download, History, X } from 'lucide-react';
import { formatDate, formatDateTime, isStockImportMovement, type InventoryItem, type InventoryMovement } from './inventoryHelpers';

type ProductHistoryModalProps = {
    item: InventoryItem;
    loading: boolean;
    /** Lineas de pedido del producto, con el folio de la cotizacion de origen. */
    sales: any[];
    movements: InventoryMovement[];
    /** Abre el archivo original de una importación masiva (recibe el id del lote). */
    onOpenImportFile?: (batchId: string) => void;
    onClose: () => void;
};

/** Ventas y movimientos auditados de un producto. */
const ProductHistoryModal = ({ item, loading, sales, movements, onOpenImportFile, onClose }: ProductHistoryModalProps) => (
    <div className="fixed inset-0 z-[2000] flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4">
        <div className="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[2rem] bg-white shadow-2xl sm:max-h-[85vh] sm:max-w-4xl sm:rounded-3xl">
            <div className="flex shrink-0 items-center justify-between gap-3 bg-gray-900 p-5 text-white sm:p-6">
                <div>
                    <h3 className="text-lg font-bold">Historial de producto</h3>
                    <p className="mt-1 text-xs font-mono text-gray-400">{item.sku} · {item.name}</p>
                </div>
                <button onClick={onClose} className="rounded-full p-2 transition-all hover:bg-white/20">
                    <X size={20} />
                </button>
            </div>

            <div className="space-y-6 overflow-y-auto overscroll-contain p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:p-6">
                {loading ? (
                    <div className="space-y-3">
                        {[1, 2, 3].map((index) => <div key={index} className="h-14 animate-pulse rounded-xl bg-gray-50" />)}
                    </div>
                ) : (
                    <>
                        <div>
                            <div className="mb-3 flex items-center gap-2">
                                <ClipboardList size={18} className="text-indigo-600" />
                                <h4 className="text-lg font-black text-slate-900">Ventas</h4>
                            </div>
                            {sales.length === 0 ? (
                                <div className="rounded-2xl border border-dashed border-slate-200 p-6 text-center text-sm font-medium text-slate-500">
                                    No hay ventas registradas para este producto.
                                </div>
                            ) : (
                                <div className="overflow-x-auto">
                                <table className="w-full min-w-[420px] text-left">
                                    <thead>
                                        <tr className="border-b border-slate-100">
                                            <th className="pb-3 text-[10px] font-black uppercase tracking-widest text-slate-400">Fecha</th>
                                            <th className="pb-3 text-[10px] font-black uppercase tracking-widest text-slate-400">Tipo</th>
                                            <th className="pb-3 text-center text-[10px] font-black uppercase tracking-widest text-slate-400">Cotización</th>
                                            <th className="pb-3 text-right text-[10px] font-black uppercase tracking-widest text-slate-400">Cantidad</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-50">
                                        {sales.map((record: any, index) => (
                                            <tr key={index}>
                                                <td className="py-4 text-xs font-bold text-slate-700">
                                                    {formatDate(record.created_at)} <span className="ml-1 text-[10px] font-medium text-slate-400">{new Date(record.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                                                </td>
                                                <td className="py-4">
                                                    <span className="rounded-md border border-red-100 bg-red-50 px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-red-600">
                                                        Venta
                                                    </span>
                                                </td>
                                                <td className="py-4 text-center">
                                                    <span className="font-mono text-xs font-bold text-indigo-600">
                                                        #{record.orders?.quotations?.folio || 'N/A'}
                                                    </span>
                                                </td>
                                                <td className="py-4 text-right">
                                                    <span className="font-bold text-red-600">-{record.quantity}</span>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                                </div>
                            )}
                        </div>

                        <div>
                            <div className="mb-3 flex items-center gap-2">
                                <History size={18} className="text-emerald-600" />
                                <h4 className="text-lg font-black text-slate-900">Movimientos auditados</h4>
                            </div>
                            {movements.length === 0 ? (
                                <div className="rounded-2xl border border-dashed border-slate-200 p-6 text-center text-sm font-medium text-slate-500">
                                    No hay movimientos auditados registrados todavía para este producto.
                                </div>
                            ) : (
                                <div className="space-y-3">
                                    {movements.map((movement) => (
                                        <div key={movement.id} className="rounded-2xl border border-slate-100 bg-slate-50/60 p-4">
                                            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                                                <div>
                                                    <p className="font-black text-slate-900">{movement.movement_type}</p>
                                                    <p className="mt-1 text-xs font-bold uppercase tracking-widest text-slate-400">
                                                        {movement.reason_code} · {formatDateTime(movement.created_at)}
                                                    </p>
                                                    {movement.reason_note && <p className="mt-2 text-sm text-slate-600">{movement.reason_note}</p>}
                                                    {onOpenImportFile && isStockImportMovement(movement) && (
                                                        <button
                                                            type="button"
                                                            onClick={() => onOpenImportFile(movement.source_id as string)}
                                                            className="mt-1 inline-flex items-center gap-1 text-xs font-black text-indigo-600 hover:underline"
                                                        >
                                                            <Download size={12} /> Archivo importado
                                                        </button>
                                                    )}
                                                </div>
                                                <div className="grid grid-cols-3 gap-3 text-center text-sm font-bold text-slate-700">
                                                    <div className="rounded-xl bg-white px-3 py-2">Antes<br />{movement.stock_before}</div>
                                                    <div className="rounded-xl bg-white px-3 py-2">Cantidad<br />{movement.direction === 'out' ? '-' : '+'}{movement.qty}</div>
                                                    <div className="rounded-xl bg-white px-3 py-2">Después<br />{movement.stock_after}</div>
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </>
                )}
            </div>
        </div>
    </div>
);

export default ProductHistoryModal;
