import { useNavigate } from 'react-router-dom';
import { Building2, CheckCircle2, ChevronRight, FileText, Mail, MapPin, Pencil, Phone, Trash2, UserCircle2, Users } from 'lucide-react';
import { checkGPSConnection } from '../../utils/gps';
import { confirmAction } from '../../utils/feedback';
import { getDistanceFromLatLonInKm, hasClientCoordinates, normalizeRut, type Client } from './clientHelpers';

type ClientCardProps = {
    client: Client;
    followupSeverity: 'normal' | 'warning' | 'critical';
    /** Responsable de la ficha; solo se muestra a quien ve todas las carteras. */
    ownerLabel?: string;
    collapsedDuplicates: number;
    canEdit: boolean;
    canDelete: boolean;
    /** Puede editar solo los dias de credito (facturacion). */
    canEditCreditOnly: boolean;
    canReassign: boolean;
    onOpen: (client: Client) => void;
    onEdit: (client: Client) => void;
    onEditCredit: (client: Client) => void;
    onDelete: (client: Client) => void;
    onCalled: (client: Client) => void;
    onEmail: (client: Client) => void;
    onReassign: (client: Client) => void;
};

/** Tarjeta de un cliente en la cartera, con sus acciones rapidas. */
const ClientCard = ({
    client,
    followupSeverity,
    ownerLabel,
    collapsedDuplicates,
    canEdit: canEditClient,
    canDelete,
    canEditCreditOnly,
    canReassign,
    onOpen,
    onEdit,
    onEditCredit,
    onDelete,
    onCalled,
    onEmail,
    onReassign,
}: ClientCardProps) => {
    const navigate = useNavigate();
    const showNeglectBadge = followupSeverity !== 'normal';

    return (
        <div className="bg-white rounded-3xl sm:rounded-[2.5rem] p-5 sm:p-8 border border-gray-100 shadow-sm hover:shadow-xl hover:-translate-y-1 transition-all duration-300 group flex flex-col justify-between sm:min-h-[340px]">
            <div className="space-y-4 sm:space-y-6 cursor-pointer" onClick={() => onOpen(client)}>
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
                                onClick={() => onEdit(client)}
                                className="p-3 text-gray-300 hover:text-indigo-500 hover:bg-indigo-50 rounded-xl transition-all md:opacity-0 md:group-hover:opacity-100"
                                title="Editar Cliente"
                            >
                                <Pencil size={18} />
                            </button>
                        )}
                        {canDelete && (
                            <>
                                <button
                                    onClick={() => onDelete(client)}
                                    className="p-3 text-gray-300 hover:text-red-500 hover:bg-red-50 rounded-xl transition-all md:opacity-0 md:group-hover:opacity-100"
                                    title="Eliminar Cliente"
                                >
                                    <Trash2 size={18} />
                                </button>
                            </>
                        )}
                        {!canDelete && canEditCreditOnly && (
                            <button
                                onClick={() => onEditCredit(client)}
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
                    {ownerLabel !== undefined && (
                        <div className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-gray-500 bg-gray-50 px-2 py-1 rounded-lg">
                            <UserCircle2 size={12} />
                            {ownerLabel}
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
                                    window.setTimeout(() => onCalled(client), 1500);
                                }}
                                className="flex items-center min-w-0 text-[10px] text-gray-500 font-bold bg-gray-50 px-3 py-3 sm:py-2 rounded-lg hover:bg-emerald-50 hover:text-emerald-600 transition-colors cursor-pointer w-full text-left"
                            >
                                <Phone size={12} className="mr-2 text-emerald-500 shrink-0" />
                                <span className="truncate">{client.phone}</span>
                            </button>
                        )}
                        {client.email && (
                            <button
                                onClick={() => onEmail(client)}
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
                {canReassign && (
                    <button
                        onClick={() => onReassign(client)}
                        className="p-4 bg-amber-50 text-amber-700 rounded-2xl hover:bg-amber-100 transition-colors"
                        title="Reasignar lead"
                    >
                        <Users size={20} />
                    </button>
                )}
            </div >
        </div>
    );
};

export default ClientCard;
