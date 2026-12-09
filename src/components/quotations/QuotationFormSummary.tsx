import { SELLER_MAX_DISCOUNT_PCT } from '../../utils/quotationDiscountApprovalFlow';
import { formatMoney } from './quotationHelpers';

type QuotationFormSummaryProps = {
    itemCount: number;
    subtotal: number;
    tax: number;
    total: number;
    maxDiscountPct: number;
    /** El usuario tiene tope de descuento de vendedor. */
    sellerLimited: boolean;
};

/** Resumen de montos y estado del descuento de la cotizacion en construccion. */
const QuotationFormSummary = ({ itemCount, subtotal, tax, total, maxDiscountPct, sellerLimited }: QuotationFormSummaryProps) => (
        <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-2xl border border-gray-100 bg-white p-4">
                <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Resumen comercial</p>
                <div className="mt-3 space-y-2 text-sm">
                    <div className="flex justify-between font-medium text-gray-600">
                        <span>Unidades</span>
                        <span>{itemCount}</span>
                    </div>
                    <div className="flex justify-between font-medium text-gray-600">
                        <span>Subtotal</span>
                        <span>{formatMoney(subtotal)}</span>
                    </div>
                    <div className="flex justify-between font-medium text-gray-600">
                        <span>IVA (19%)</span>
                        <span>{formatMoney(tax)}</span>
                    </div>
                    <div className="pt-2 border-t border-gray-100 flex justify-between font-black text-indigo-700">
                        <span>Total final</span>
                        <span>{formatMoney(total)}</span>
                    </div>
                </div>
            </div>
            <div className="rounded-2xl border border-gray-100 bg-gray-50 p-4">
                <p className="text-[10px] uppercase tracking-widest font-black text-gray-400">Estado de descuento</p>
                <p className={`mt-2 text-sm font-bold ${maxDiscountPct > SELLER_MAX_DISCOUNT_PCT ? 'text-red-600' : 'text-emerald-600'}`}>
                    Máximo aplicado: {maxDiscountPct.toFixed(2)}%
                </p>
                {sellerLimited && maxDiscountPct > SELLER_MAX_DISCOUNT_PCT && (
                    <p className="mt-2 text-xs font-medium text-red-600">
                        Supera el {SELLER_MAX_DISCOUNT_PCT}%. La autorización se solicitará cuando intentes pasar la cotización a pedido.
                    </p>
                )}
                {sellerLimited && maxDiscountPct <= SELLER_MAX_DISCOUNT_PCT && (
                    <p className="mt-2 text-xs font-medium text-gray-500">
                        Dentro del límite permitido para vendedor.
                    </p>
                )}
            </div>
        </div>
);

export default QuotationFormSummary;
