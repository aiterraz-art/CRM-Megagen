import { AlertCircle } from 'lucide-react';
import type { CollectionsDebtSnapshot } from '../../utils/collectionsLinking';
import { formatMoney } from './quotationHelpers';

/** Aviso de facturas vencidas del cliente, visible mientras se arma la cotizacion. */
const OverdueDebtWarning = ({ debt }: { debt: CollectionsDebtSnapshot }) => (
        <div className="mb-4 p-4 rounded-2xl border border-amber-200 bg-amber-50 text-amber-900">
            <div className="flex items-start gap-3">
                <AlertCircle size={18} className="mt-0.5 text-amber-600 shrink-0" />
                <div>
                    <p className="text-sm font-black uppercase tracking-widest">Cliente con deuda vencida</p>
                    <p className="mt-1 text-sm font-medium">
                        Tiene {debt.overdue_documents} factura(s) vencida(s) por {formatMoney(debt.overdue_total)}.
                    </p>
                    <p className="mt-1 text-xs font-medium text-amber-800">
                        Documento más antiguo: {debt.oldest_overdue_document_number || 'N/D'} ·
                        Vencimiento: {debt.oldest_overdue_due_date ? new Date(debt.oldest_overdue_due_date).toLocaleDateString('es-CL') : 'N/D'}
                    </p>
                </div>
            </div>
        </div>
);

export default OverdueDebtWarning;
