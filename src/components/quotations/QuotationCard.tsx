import { Clock, Edit2, Eye, History, MapPin, MessageSquare, Share2, ShoppingBag, Trash2 } from 'lucide-react';
import { isDiscountApprovalCurrent } from '../../utils/quotationDiscountApprovalFlow';
import {
    canCloseQuotationSale,
    formatMoney,
    getQuotationStatusLabel,
    getQuotationStatusStyles,
    isQuotationConverted,
    normalizePhoneForWhatsapp,
} from './quotationHelpers';

type QuotationCardProps = {
    q: any;
    actorId: string | null | undefined;
    canConvertAnyQuotation: boolean;
    canViewConversionTrace: boolean;
    canEdit: boolean;
    submitting: boolean;
    isDeleting: boolean;
    onView: (quotation: any) => void;
    onShareWhatsApp: (quotation: any) => void;
    onShareEmail: (quotation: any) => void;
    onConvertToOrder: (quotation: any) => void;
    onShowLocation: (quotation: any) => void;
    onShowConversionHistory: (quotation: any) => void;
    onEdit: (quotation: any) => void;
    onDelete: (quotationId: string) => void;
};

/** Tarjeta de una cotizacion en el listado, con sus acciones. */
const QuotationCard = ({
    q,
    actorId,
    canConvertAnyQuotation,
    canViewConversionTrace,
    canEdit,
    submitting,
    isDeleting,
    onView,
    onShareWhatsApp,
    onShareEmail,
    onConvertToOrder,
    onShowLocation,
    onShowConversionHistory,
    onEdit,
    onDelete,
}: QuotationCardProps) => {
    const hasWhatsappTarget = Boolean(normalizePhoneForWhatsapp(q.client_phone || q.client?.phone));
    const hasEmailTarget = Boolean(String(q.client_email || q.client?.email || '').trim());
    const canConvertOrder = canCloseQuotationSale(canConvertAnyQuotation, actorId, q.seller_id);
    const isConvertedQuotation = isQuotationConverted(q);

    return (
        <div className="premium-card p-4 flex flex-col justify-between group">
            <div className="space-y-3">
                <div className="flex justify-between items-start gap-2">
                    <div className="shrink-0 w-10 h-10 bg-indigo-50 rounded-xl flex items-center justify-center border border-indigo-100 text-indigo-600 font-black text-sm uppercase shadow-sm">
                        {(q.client_name || 'CL').substring(0, 2)}
                    </div>
                    <div className="flex flex-col items-end gap-1 min-w-0">
                        <div className="flex flex-wrap justify-end gap-1">
                            {/* Stage Badge */}
                            {q.stage && (
                                <span className={`px-1.5 py-0.5 rounded-md text-[7px] font-black uppercase tracking-wide border ${q.stage === 'won' ? 'bg-emerald-100 text-emerald-700 border-emerald-200' :
                                    q.stage === 'lost' ? 'bg-red-100 text-red-700 border-red-200' :
                                        q.stage === 'sent' ? 'bg-blue-100 text-blue-700 border-blue-200' :
                                        q.stage === 'negotiation' ? 'bg-amber-100 text-amber-700 border-amber-200' :
                                            q.stage === 'contacted' ? 'bg-blue-100 text-blue-700 border-blue-200' :
                                                'bg-gray-100 text-gray-600 border-gray-200'
                                    }`}>
                                    {q.stage === 'won' ? 'Ganada' :
                                        q.stage === 'lost' ? 'Perdida' :
                                            q.stage === 'sent' ? 'Enviada' :
                                            q.stage === 'negotiation' ? 'Negociación' :
                                        q.stage === 'contacted' ? 'Contactado' : 'Nueva'}
                                </span>
                            )}
                            <span className={`px-2 py-0.5 rounded-md text-[8px] font-black uppercase tracking-widest border shadow-sm ${getQuotationStatusStyles(q.status)}`}>
                                {getQuotationStatusLabel(q.status)}
                            </span>
                        </div>
                        {q.interaction_type && (
                            <span className={`px-1.5 py-0.5 rounded-md text-[7px] font-bold uppercase tracking-wide border ${q.interaction_type === 'Presencial' ? 'bg-purple-50 text-purple-700 border-purple-100' :
                                q.interaction_type === 'WhatsApp' ? 'bg-green-50 text-green-700 border-green-100' :
                                    'bg-blue-50 text-blue-700 border-blue-100'
                                }`}>
                                {q.interaction_type}
                            </span>
                        )}
                        <p className="text-[9px] font-bold text-gray-400 italic break-all text-right">Folio {q.folio || 'N/A'}</p>
                    </div>
                </div>

                <div>
                    <h3 className="text-base font-black text-gray-900 group-hover:text-indigo-600 transition-colors truncate uppercase tracking-tight" title={q.client_name}>
                        {q.client_name}
                    </h3>
                    <div className="flex items-center text-[9px] text-gray-400 font-bold uppercase tracking-wider mt-0.5">
                        <Clock size={11} className="mr-1 text-indigo-400" />
                        <span>{new Date(q.created_at).toLocaleDateString()}</span>
                        <span className="mx-1.5 text-gray-200">|</span>
                        <span>{new Date(q.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                </div>

                <div className="grid grid-cols-2 gap-2 py-2 border-t border-gray-50">
                    <div className="min-w-0">
                        <p className="text-[9px] text-gray-400 font-black uppercase tracking-widest mb-1">Vendedor</p>
                        <p className="text-[11px] font-bold text-gray-700 truncate">{q.seller_name}</p>
                    </div>
                    <div className="text-right">
                        <p className="text-[9px] text-gray-400 font-black uppercase tracking-widest mb-1">Total Cotizado</p>
                        <p className="text-xs font-black text-indigo-600">{formatMoney(q.total_amount)}</p>
                    </div>
                </div>

                <div className="px-3 py-2 bg-gray-50/60 rounded-xl border border-gray-100">
                    <p className="text-[9px] font-bold text-gray-500 uppercase truncate">
                        {q.client_contact || 'Sin contacto'} | {q.client_phone || 'Sin teléfono'}
                    </p>
                </div>

                {q.sent_at && (
                    <div className="px-3 py-2 bg-blue-50 rounded-xl border border-blue-100">
                        <p className="text-[9px] font-black text-blue-700 uppercase tracking-wider">
                            Enviada a cliente
                        </p>
                        <p className="text-[10px] font-bold text-blue-600">
                            {new Date(q.sent_at).toLocaleDateString('es-CL')} {new Date(q.sent_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </p>
                    </div>
                )}
            </div>

            <div className="pt-3 mt-auto space-y-2">
                <button
                    onClick={() => onView(q)}
                    className="w-full bg-gray-900 text-white py-3 md:py-2 rounded-lg text-[10px] md:text-[9px] font-black uppercase tracking-widest shadow-lg active:scale-95 transition-all flex items-center justify-center hover:bg-indigo-700 hover:shadow-indigo-100"
                >
                    <Eye size={12} className="mr-1.5" />
                    Ver Documento
                </button>
                <div className="flex flex-wrap gap-2">
                    <button
                        onClick={() => onShareWhatsApp(q)}
                        disabled={!hasWhatsappTarget || isConvertedQuotation}
                        className={`flex-1 min-w-[78px] px-2 py-3 md:py-2 rounded-lg text-[10px] md:text-[9px] font-black uppercase tracking-widest shadow-sm border active:scale-95 transition-all flex items-center justify-center ${!hasWhatsappTarget || isConvertedQuotation
                                ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'
                                : 'bg-emerald-50 text-emerald-700 border-emerald-100 hover:bg-emerald-600 hover:text-white'
                            }`}
                        title={
                            isConvertedQuotation
                                ? `Esta cotización ya fue convertida a pedido${q.linked_order_folio ? ` #${q.linked_order_folio}` : ''}.`
                                : hasWhatsappTarget
                                    ? 'Enviar por WhatsApp'
                                    : 'Cliente sin celular válido'
                        }
                    >
                        <MessageSquare size={12} className="mr-1" />
                        WSP
                    </button>

                    <button
                        onClick={() => onShareEmail(q)}
                        disabled={!hasEmailTarget || isConvertedQuotation}
                        className={`flex-1 min-w-[86px] px-2 py-3 md:py-2 rounded-lg text-[10px] md:text-[9px] font-black uppercase tracking-widest shadow-sm border active:scale-95 transition-all flex items-center justify-center ${!hasEmailTarget || isConvertedQuotation
                                ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'
                                : 'bg-blue-50 text-blue-700 border-blue-100 hover:bg-blue-600 hover:text-white'
                            }`}
                        title={
                            isConvertedQuotation
                                ? `Esta cotización ya fue convertida a pedido${q.linked_order_folio ? ` #${q.linked_order_folio}` : ''}.`
                                : hasEmailTarget
                                    ? 'Compartir PDF con correo como respaldo'
                                    : 'Cliente sin correo'
                        }
                    >
                        <Share2 size={12} className="mr-1" />
                        Compartir
                    </button>

                    {(q.status !== 'approved' || isConvertedQuotation) && (
                        <button
                            onClick={() => onConvertToOrder(q)}
                            disabled={submitting || !canConvertOrder || isConvertedQuotation}
                            className={`flex-1 min-w-[110px] px-2 py-3 md:py-2 rounded-lg text-[10px] md:text-[9px] font-black uppercase tracking-widest shadow-sm border active:scale-95 transition-all flex items-center justify-center ${submitting || !canConvertOrder || isConvertedQuotation
                                ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'
                                : 'bg-green-50 text-green-600 border-green-100 hover:bg-green-600 hover:text-white'
                                }`}
                            title={
                                isConvertedQuotation
                                    ? `Esta cotización ya fue convertida a pedido${q.linked_order_folio ? ` #${q.linked_order_folio}` : ''}.`
                                    : canConvertOrder
                                        ? 'Convertir en Pedido'
                                        : 'Solo el vendedor dueño, un admin o facturación pueden convertir y enviar el correo'
                            }
                        >
                            <ShoppingBag size={12} className="mr-1" />
                            {isConvertedQuotation ? 'Pedido generado' : q.status === 'sent' ? 'Cerrar Venta' : 'Vender'}
                        </button>
                    )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    {q.discount_approval?.status && (
                        !isDiscountApprovalCurrent(q.discount_approval, q) && q.discount_approval.status !== 'rejected' ? (
                            <span
                                title="La cotización cambió después de la solicitud: hay que pedir la autorización de nuevo."
                                className="px-1.5 py-1 rounded-lg text-[8px] font-black uppercase border bg-gray-50 text-gray-600 border-gray-200"
                            >
                                Desc. por renovar
                            </span>
                        ) : (
                            <span className={`px-1.5 py-1 rounded-lg text-[8px] font-black uppercase border ${q.discount_approval.status === 'pending' ? 'bg-amber-50 text-amber-700 border-amber-100' : q.discount_approval.status === 'approved' ? 'bg-emerald-50 text-emerald-700 border-emerald-100' : 'bg-red-50 text-red-700 border-red-100'}`}>
                                Desc. {q.discount_approval.status === 'pending' ? 'Pendiente' : q.discount_approval.status === 'approved' ? 'Aprobado' : 'Rechazado'}
                            </span>
                        )
                    )}
                    <div className="flex items-center gap-1 ml-auto">
                        {q.location && (
                            <button
                                onClick={() => onShowLocation(q)}
                                className="p-2.5 md:p-2 bg-white text-gray-400 rounded-lg border border-gray-100 hover:text-indigo-600 hover:bg-indigo-50 transition-all"
                                title="Ver Ubicación"
                            >
                                <MapPin size={14} />
                            </button>
                        )}
                        <>
                            {canViewConversionTrace && (
                                <button
                                    onClick={() => onShowConversionHistory(q)}
                                    className="p-2.5 md:p-2 bg-white text-gray-400 rounded-lg border border-gray-100 hover:text-slate-700 hover:bg-slate-50 transition-all"
                                    title="Ver trazabilidad de conversión"
                                >
                                    <History size={14} />
                                </button>
                            )}
                            {canEdit && (
                                <>
                                <button
                                    onClick={() => onEdit(q)}
                                    disabled={isConvertedQuotation}
                                    className={`p-2.5 md:p-2 bg-white rounded-lg border border-gray-100 transition-all ${isConvertedQuotation
                                        ? 'text-gray-300 cursor-not-allowed'
                                        : 'text-gray-400 hover:text-amber-600 hover:bg-amber-50'
                                        }`}
                                    title={isConvertedQuotation
                                        ? `La cotización ya fue convertida a pedido${q.linked_order_folio ? ` #${q.linked_order_folio}` : ''} y ya no se puede editar.`
                                        : 'Editar'}
                                >
                                    <Edit2 size={14} />
                                </button>
                                <button
                                    onClick={() => onDelete(q.id)}
                                    disabled={isDeleting}
                                    className={`p-2.5 md:p-2 bg-white text-gray-400 rounded-lg border border-gray-100 hover:text-red-600 hover:bg-red-50 transition-all ${isDeleting ? 'opacity-50 cursor-not-allowed' : ''}`}
                                    title="Eliminar"
                                >
                                    {isDeleting ? (
                                        <div className="w-4 h-4 border-2 border-red-600 border-t-transparent animate-spin rounded-full"></div>
                                    ) : (
                                        <Trash2 size={14} />
                                    )}
                                </button>
                                </>
                            )}
                        </>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default QuotationCard;
