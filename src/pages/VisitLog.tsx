import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { supabase } from '../services/supabase';
import { calculateDistance } from '../utils/geo';
import { checkGPSConnection } from '../utils/gps';

import { useUser } from '../contexts/UserContext';
import { Database } from '../types/supabase';
import { MapPin, Clock, Camera, CheckCircle, ChevronRight, AlertCircle, Navigation, ShoppingCart, Headset, ExternalLink } from 'lucide-react';
import { useVisit } from '../contexts/VisitContext';
import VisualEvidence from '../components/VisualEvidence';
import VisitCheckoutModal from '../components/modals/VisitCheckoutModal';
import { APIProvider } from '@vis.gl/react-google-maps';
import ClientFormModal from '../components/modals/ClientFormModal';
import ScheduleVisitModal from '../components/modals/ScheduleVisitModal';
import { isProspectStatus } from '../utils/prospect';
import ConfettiBurst, { ConfettiBurstController } from '../components/ConfettiBurst';
import { clearVisitCheckoutDraft, loadVisitCheckoutDraft, saveVisitCheckoutDraft } from '../utils/visitCheckoutDraft';
import { cleanupTransientColdVisitClient } from '../utils/coldVisitClientLifecycle';
import { buildVirtualChannelUrl, getVirtualChannelLabel, isVirtualVisit, openVirtualChannel, VirtualChannel, VirtualCheckoutDetails } from '../utils/virtualVisits';

import { notify, confirmAction } from '../utils/feedback';
type Client = Database['public']['Tables']['clients']['Row'];

const VisitLog = () => {
    const { clientId } = useParams<{ clientId: string }>();
    const { profile, hasPermission } = useUser();
    const { startVisit, activeVisit, endVisit } = useVisit(); // Use context
    const navigate = useNavigate();
    const [client, setClient] = useState<Client | null>(null);
    // Use activeVisit if available, or fall back to local state if needed (though activeVisit is better)
    const [visitId, setVisitId] = useState<string | null>(null);
    const [isNear, setIsNear] = useState(false);

    // Missing state variables restored:
    const [loading, setLoading] = useState(true);
    const [visitStartTime, setVisitStartTime] = useState<Date | null>(null);
    const [elapsedTime, setElapsedTime] = useState<number>(0);
    const [showOrder, setShowOrder] = useState(false);
    const [showEvidence, setShowEvidence] = useState(false);
    const [finishing, setFinishing] = useState(false);
    const [checkingIn, setCheckingIn] = useState(false);
    const [showNotesModal, setShowNotesModal] = useState(false);
    const [visitNotes, setVisitNotes] = useState('');
    const [leadScore, setLeadScore] = useState<number | null>(null);
    const [checkoutClientEmail, setCheckoutClientEmail] = useState('');
    const [checkoutDoctorName, setCheckoutDoctorName] = useState('');
    const [checkoutDoctorSpecialty, setCheckoutDoctorSpecialty] = useState('');
    const [showScheduleModal, setShowScheduleModal] = useState(false);
    const [confettiController, setConfettiController] = useState<ConfettiBurstController | null>(null);
    const isVirtualFlow = isVirtualVisit(activeVisit) && activeVisit?.client_id === clientId;

    // Client Validation State
    // Client Validation State
    const [showClientForm, setShowClientForm] = useState(() => {
        return localStorage.getItem('visit_log_client_modal_open') === 'true';
    });

    // Persist Modal State
    useEffect(() => {
        if (showClientForm) {
            localStorage.setItem('visit_log_client_modal_open', 'true');
        } else {
            localStorage.removeItem('visit_log_client_modal_open');
        }
    }, [showClientForm]);

    useEffect(() => {
        const fetchClient = async () => {
            if (!clientId) return;
            const { data } = await (supabase.from('clients') as any).select('*').eq('id', clientId).single();
            if (data) {
                // Security Check
                const canViewAll = hasPermission('VIEW_ALL_CLIENTS') || hasPermission('VIEW_TEAM_STATS');
                if (!canViewAll && data.created_by !== profile?.id) {
                    notify.error('Acceso denegado: Este cliente no está en tu cartera.');
                    navigate('/');
                    return;
                }

                setClient(data as any as Client);
                checkGeofence(data as any as Client);
            }
            setLoading(false);
        };
        if (profile) fetchClient();
    }, [clientId, profile, hasPermission, navigate]);

    useEffect(() => {
        if (!activeVisit?.id) {
            setShowNotesModal(false);
            setVisitNotes('');
            setLeadScore(null);
            setCheckoutClientEmail('');
            setCheckoutDoctorName('');
            setCheckoutDoctorSpecialty('');
            return;
        }

        const draft = loadVisitCheckoutDraft(activeVisit.id);
        if (draft) {
            setShowNotesModal(draft.isOpen);
            setVisitNotes(draft.notes);
            setLeadScore(draft.leadScore ?? client?.lead_score ?? null);
            setCheckoutClientEmail(draft.clientEmail || client?.email || '');
            setCheckoutDoctorName(draft.doctorName || client?.purchase_contact || '');
            setCheckoutDoctorSpecialty(draft.doctorSpecialty || client?.doctor_specialty || '');
            return;
        }

        setCheckoutClientEmail(client?.email || '');
        setCheckoutDoctorName(client?.purchase_contact || '');
        setCheckoutDoctorSpecialty(client?.doctor_specialty || '');
        setLeadScore(client?.lead_score ?? null);
    }, [activeVisit?.id, client?.id]);

    useEffect(() => {
        if (!activeVisit?.id) return;

        saveVisitCheckoutDraft({
            visitId: activeVisit.id,
            isOpen: showNotesModal,
            notes: visitNotes,
            leadScore,
            clientEmail: checkoutClientEmail,
            doctorName: checkoutDoctorName,
            doctorSpecialty: checkoutDoctorSpecialty,
            updatedAt: new Date().toISOString()
        });
    }, [activeVisit?.id, showNotesModal, visitNotes, leadScore, checkoutClientEmail, checkoutDoctorName, checkoutDoctorSpecialty]);

    const checkGeofence = async (clientData: Client) => {
        if (!clientData.lat || !clientData.lng) {
            // No origin point to compare: allow normal check-in flow.
            setIsNear(true);
            return;
        }
        try {
            // Non-blocking check for UI feedback
            const position = await checkGPSConnection({ showAlert: false, timeoutMs: 10000, retries: 1, minAccuracyMeters: 800 });
            const dist = calculateDistance(position.coords.latitude, position.coords.longitude, clientData.lat, clientData.lng);
            setIsNear(dist < 2000); // 2km toleranceance
        } catch (e) {
            console.warn("Geofence check failed due to GPS", e);
            // If GPS is unavailable we keep the flow available with warning only.
            setIsNear(false);
        }
    };

    // Sync local visitId with global activeVisit
    useEffect(() => {
        if (activeVisit && activeVisit.client_id === clientId && activeVisit.check_in_time) {
            setVisitId(activeVisit.id);
            setVisitStartTime(new Date(activeVisit.check_in_time));
        }
    }, [activeVisit, clientId]);

    useEffect(() => {
        let interval: any;
        if (visitId && visitStartTime) {
            interval = setInterval(() => {
                const now = new Date();
                const diff = Math.floor((now.getTime() - visitStartTime.getTime()) / 1000);
                setElapsedTime(diff);
            }, 1000);
        }
        return () => clearInterval(interval);
    }, [visitId, visitStartTime]);

    const handleCheckIn = async () => {
        if (!clientId || !profile) {
            notify.error("Error: No se pudo identificar al cliente o al usuario. Intenta recargar la página.");
            return;
        }

        if (!isNear) {
            const confirmForce = await confirmAction("⚠️ ADVERTENCIA DE DISTANCIA\n\nEstás a más de 2km del cliente.\n¿Deseas FORZAR el inicio de la visita de todos modos?\n\nEsta acción quedará registrada.");
            if (!confirmForce) return;
        }

        setCheckingIn(true);
        try {
            // Use Global Context to start visit
            const newVisit = await startVisit(clientId);

            if (newVisit) {
                setVisitId(newVisit.id);
                setVisitStartTime(newVisit.check_in_time ? new Date(newVisit.check_in_time) : new Date());
            } else if (activeVisit?.id) {
                notify.warning('Ya existe una visita activa en tu sesión.');
            }
        } catch (error: any) {
            console.error("Catch error:", error);
            notify.error(`Error inesperado: ${error.message || 'Error desconocido'}`);
        } finally {
            setCheckingIn(false);
        }
    };

    const formatTime = (totalSeconds: number) => {
        const isOvertime = totalSeconds > 20 * 60; // 20 minutes limit
        const displaySeconds = isOvertime ? totalSeconds - (20 * 60) : (20 * 60) - totalSeconds;

        const minutes = Math.floor(displaySeconds / 60);
        const seconds = displaySeconds % 60;
        const formatted = `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;

        return { formatted, isOvertime };
    };

    const handleCheckOut = async (virtual?: VirtualCheckoutDetails) => {
        if (!visitId) return;
        setFinishing(true);

        try {
            const isColdVisitFlow = (activeVisit?.type || '').toLowerCase() === 'cold_visit';
            const requiresProspectCompletion = isProspectStatus(client?.status);
            if (client && (requiresProspectCompletion || isColdVisitFlow)) {
                const normalizedEmail = checkoutClientEmail.trim().toLowerCase();
                const validEmail = /\S+@\S+\.\S+/.test(normalizedEmail);
                const doctorNameClean = checkoutDoctorName.trim();
                const doctorSpecialtyClean = checkoutDoctorSpecialty.trim();
                if (requiresProspectCompletion && !validEmail) {
                    notify.warning('Debes ingresar un correo válido del cliente para finalizar la visita en frío.');
                    setFinishing(false);
                    return;
                }
                if (requiresProspectCompletion && leadScore === null) {
                    notify.warning('Debes calificar el nivel de interés del prospecto para finalizar.');
                    setFinishing(false);
                    return;
                }
                if (isColdVisitFlow && (!doctorNameClean || !doctorSpecialtyClean)) {
                    notify.warning('Debes ingresar nombre del doctor y su especialidad para finalizar la visita en frío.');
                    setFinishing(false);
                    return;
                }
                const { error: clientUpdateError } = await supabase
                    .from('clients')
                    .update({
                        ...(requiresProspectCompletion ? {
                            lead_score: leadScore,
                            email: normalizedEmail
                        } : {}),
                        ...(isColdVisitFlow ? {
                            purchase_contact: doctorNameClean,
                            doctor_specialty: doctorSpecialtyClean
                        } : {})
                    })
                    .eq('id', client.id);

                if (clientUpdateError) throw clientUpdateError;
                setClient((prev) => prev ? {
                    ...prev,
                    ...(requiresProspectCompletion ? {
                        email: normalizedEmail,
                        lead_score: leadScore
                    } : {}),
                    ...(isColdVisitFlow ? {
                        purchase_contact: doctorNameClean,
                        doctor_specialty: doctorSpecialtyClean
                    } : {})
                } : prev);
            }
            const closed = await endVisit({ notes: visitNotes, virtual });
            if (closed) {
                if (isColdVisitFlow && client) {
                    const cleanupResult = await cleanupTransientColdVisitClient({
                        visitId,
                        client,
                        clientEmail: checkoutClientEmail,
                        doctorName: checkoutDoctorName,
                        doctorSpecialty: checkoutDoctorSpecialty
                    });

                    if (cleanupResult.removed) {
                        notify.warning('La visita en frío quedó registrada, pero la ficha no se guardó como cliente porque sigue sin RUT.');
                    } else if (cleanupResult.reason === 'linked_records') {
                        notify.warning('La visita quedó registrada, pero la ficha temporal se mantuvo porque ya tiene cotizaciones o ventas asociadas.');
                    }
                }

                clearVisitCheckoutDraft(activeVisit?.id || visitId || '');
                navigate('/');
            }
        } catch (error) {
            console.error("CheckOut error in VisitLog:", error);
        } finally {
            setFinishing(false);
        }
    };

    const handleQuotationClick = () => {
        if (!client) return;

        // Validation Logic for Prospects
        // Check if status is prospect OR if critical fields are missing
        const isProspect = isProspectStatus((client as any).status);
        const isMissingData = !client.rut || !client.email || !client.phone;

        if (isProspect || isMissingData) {
            notify.warning("⚠️ DATOS INCOMPLETOS\n\nPara generar una cotización formal, debes completar la ficha del cliente (RUT, Email, Teléfono, etc.).");
            setShowClientForm(true);
        } else {
            // Virtual visits link the quotation (and the order it becomes) to the visit.
            navigate('/quotations', { state: { client, sourceVisitId: isVirtualFlow ? visitId : null } });
        }
    };

    if (loading) return <div className="p-8 text-center text-gray-400 font-bold uppercase tracking-widest">Verifying Identity...</div>;
    if (!client) return <div className="p-8 text-center text-red-500 font-bold">Client not found</div>;

    const isColdVisitFlow = (activeVisit?.type || '').toLowerCase() === 'cold_visit';
    const virtualChannelUrl = isVirtualFlow && activeVisit?.channel
        ? buildVirtualChannelUrl(activeVisit.channel as VirtualChannel, client)
        : null;

    // Previous conditional visual return was removed here.

    return (
        <APIProvider apiKey={import.meta.env.VITE_GOOGLE_MAPS_API_KEY} libraries={['places']}>
            <div className="max-w-4xl mx-auto space-y-5 sm:space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-700">
                {/* Visual Evidence Modal */}
                {showEvidence && visitId && (
                    <VisualEvidence
                        visitId={visitId}
                        clientName={client?.name}
                        onClose={() => setShowEvidence(false)}
                    />
                )}

                {/* Notes Modal */}
                <VisitCheckoutModal
                    isOpen={showNotesModal}
                    persistenceKey={visitId ? `visit-checkout:${visitId}` : `visit-checkout:client:${client.id}`}
                    notes={visitNotes}
                    onNotesChange={setVisitNotes}
                    leadScore={leadScore}
                    onLeadScoreChange={setLeadScore}
                    showLeadScore={isProspectStatus(client?.status)}
                    requireClientEmail={isProspectStatus(client?.status)}
                    clientEmail={checkoutClientEmail}
                    onClientEmailChange={setCheckoutClientEmail}
                    requireDoctorDetails={isColdVisitFlow}
                    doctorName={checkoutDoctorName}
                    onDoctorNameChange={setCheckoutDoctorName}
                    doctorSpecialty={checkoutDoctorSpecialty}
                    onDoctorSpecialtyChange={setCheckoutDoctorSpecialty}
                    onSave={handleCheckOut}
                    onClose={() => setShowNotesModal(false)}
                    onSchedule={() => setShowScheduleModal(true)}
                    saving={finishing}
                    virtualChannel={isVirtualFlow ? activeVisit?.channel || 'call' : null}
                    startedAt={activeVisit?.check_in_time}
                />

                {/* Schedule Modal Integration */}
                <ScheduleVisitModal
                    isOpen={showScheduleModal}
                    onClose={() => setShowScheduleModal(false)}
                    client={client}
                    onSaved={() => {
                        setShowScheduleModal(false);
                        // Optional: show a success indicator or toast
                    }}
                />

                {/* Client Completion Modal */}
                {client && (
                    <ClientFormModal
                        isOpen={showClientForm}
                        onClose={() => setShowClientForm(false)}
                        initialData={client}
                        title="Completar Ficha Cliente"
                        persistenceKey={`visitlog-complete-client:${client.id}`}
                        onSave={async (updatedData) => {
                            const wasProspect = isProspectStatus(client.status);
                            const { error } = await supabase
                                .from('clients')
                                .update({ ...updatedData, status: 'active' }) // Upgrade to active once saved
                                .eq('id', client.id);

                            if (error) throw error;

                            // Update local state
                            setClient({ ...client, ...updatedData, status: 'active' } as any);
                            if (wasProspect) {
                                try {
                                    confettiController?.celebrate();
                                } catch (confettiError) {
                                    console.warn('Confetti failed but conversion succeeded:', confettiError);
                                }
                            }
                            notify.success("Ficha actualizada correctamente. Ahora puedes cotizar.");
                            navigate('/quotations', { state: { client: { ...client, ...updatedData, status: 'active' }, sourceVisitId: isVirtualFlow ? visitId : null } });
                        }}
                    />
                )}


                {/* Header Info */}
                <div className="premium-card p-5 sm:p-8 flex flex-col md:flex-row items-center justify-between gap-5 sm:gap-8 relative overflow-hidden">
                    <div className="absolute top-0 right-0 p-8 opacity-5">
                        <Navigation size={120} />
                    </div>
                    <div className="flex items-center gap-4 sm:gap-0 sm:space-x-6 w-full md:w-auto min-w-0">
                        <div className="w-14 h-14 sm:w-20 sm:h-20 shrink-0 bg-dental-50 rounded-2xl sm:rounded-[2rem] flex items-center justify-center border border-dental-100 shadow-xl shadow-dental-50">
                            <span className="text-xl sm:text-3xl font-black text-dental-600">{client.name.substring(0, 2)}</span>
                        </div>
                        <div className="min-w-0">
                            <h2 className="text-2xl sm:text-3xl font-black text-gray-900 break-words">{client.name}</h2>
                            <div className="flex items-start sm:items-center text-gray-400 font-bold text-sm mt-1 min-w-0 break-words">
                                <MapPin size={16} className="mr-2 text-dental-400 shrink-0 mt-0.5 sm:mt-0" />
                                {client.address}
                            </div>
                        </div>
                    </div>
                    {isVirtualFlow ? (
                        <div className="flex flex-col items-center">
                            <div className="px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-[0.2em] mb-2 text-center bg-indigo-50 text-indigo-600 border border-indigo-100 flex items-center gap-2">
                                <Headset size={14} /> Gestión virtual · {getVirtualChannelLabel(activeVisit?.channel)}
                            </div>
                            <p className="text-xs text-gray-400 font-bold">SIN GEOLOCALIZACIÓN</p>
                        </div>
                    ) : (
                        <div className="flex flex-col items-center">
                            <div className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-[0.2em] mb-2 ${isNear ? 'bg-green-50 text-green-600 border border-green-100' : 'bg-red-50 text-red-600 border border-red-100'}`}>
                                {isNear ? '• Secure Proximity Active' : '! Distance Warning'}
                            </div>
                            <p className="text-xs text-gray-400 font-bold">2KM GEOSHIELD ACTIVE</p>
                        </div>
                    )}
                </div>

                {!visitId ? (
                    <div className="premium-card p-6 sm:p-12 text-center space-y-6 sm:space-y-8 bg-side-gradient/5 border-dashed border-2 border-dental-200">
                        <div className="space-y-2">
                            <h3 className="text-xl sm:text-2xl font-black text-gray-900">Ready to start?</h3>
                            <p className="text-gray-400 font-medium">Your location is verified. Please check-in to begin logging the visit.</p>
                        </div>
                        <button
                            onClick={handleCheckIn}
                            disabled={checkingIn}
                            className={`w-full max-w-sm py-5 rounded-[2rem] font-black text-lg shadow-2xl transition-all active:scale-95 disabled:opacity-60 disabled:cursor-wait ${isNear ? 'bg-dental-600 text-white shadow-dental-200' : 'bg-red-500 text-white shadow-red-200'}`}
                        >
                            {checkingIn ? 'Iniciando...' : isNear ? 'Establish Check-in' : 'Forzar Check-in (Fuera de Rango)'}
                        </button>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
                        {isVirtualFlow ? (
                            <button
                                onClick={() => virtualChannelUrl && openVirtualChannel(virtualChannelUrl)}
                                disabled={!virtualChannelUrl}
                                className="premium-card p-5 sm:p-8 flex items-center justify-between gap-3 group hover:border-dental-400 transition-all text-left disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                <div className="flex items-center space-x-4 min-w-0">
                                    <div className="p-4 shrink-0 bg-indigo-50 text-indigo-600 rounded-2xl group-hover:bg-indigo-600 group-hover:text-white transition-all">
                                        <Headset size={24} />
                                    </div>
                                    <div>
                                        <p className="font-black text-gray-900">Abrir {getVirtualChannelLabel(activeVisit?.channel)}</p>
                                        <p className="text-xs text-gray-400 font-bold uppercase tracking-wider">
                                            {virtualChannelUrl ? 'Contactar al cliente' : 'Sin dato de contacto en la ficha'}
                                        </p>
                                    </div>
                                </div>
                                <ExternalLink size={20} className="text-gray-200" />
                            </button>
                        ) : (
                            <button
                                onClick={() => setShowEvidence(true)}
                                className="premium-card p-5 sm:p-8 flex items-center justify-between gap-3 group hover:border-dental-400 transition-all text-left"
                            >
                                <div className="flex items-center space-x-4 min-w-0">
                                    <div className="p-4 shrink-0 bg-blue-50 text-blue-600 rounded-2xl group-hover:bg-blue-600 group-hover:text-white transition-all">
                                        <Camera size={24} />
                                    </div>
                                    <div>
                                        <p className="font-black text-gray-900">Visual Evidence</p>
                                        <p className="text-xs text-gray-400 font-bold uppercase tracking-wider">Sync Clinic Photos</p>
                                    </div>
                                </div>
                                <ChevronRight size={20} className="text-gray-200" />
                            </button>
                        )}

                        <button
                            onClick={handleQuotationClick}
                            className="premium-card p-5 sm:p-8 flex items-center justify-between gap-3 group hover:border-dental-400 transition-all text-left"
                        >
                            <div className="flex items-center space-x-4 min-w-0">
                                <div className="p-4 shrink-0 bg-teal-50 text-teal-600 rounded-2xl group-hover:bg-teal-600 group-hover:text-white transition-all">
                                    <ShoppingCart size={24} />
                                </div>
                                <div>
                                    <p className="font-black text-gray-900">Generar Cotización</p>
                                    <p className="text-xs text-gray-400 font-bold uppercase tracking-wider">Crear Propuesta</p>
                                </div>
                            </div>
                            <ChevronRight size={20} className="text-gray-200" />
                        </button>

                        <div className="md:col-span-2 p-4 text-center text-gray-400 text-xs uppercase tracking-widest font-bold bg-gray-50 rounded-xl border border-gray-100">
                            {isVirtualFlow ? 'La gestión está en curso' : 'La visita está en curso'}. Usa la barra inferior para terminar.
                        </div>

                        {/* Checkout Button */}
                        <button
                            onClick={() => setShowNotesModal(true)}
                            disabled={finishing}
                            className="md:col-span-2 p-5 sm:p-6 bg-red-50 text-red-600 rounded-2xl font-black text-lg hover:bg-red-600 hover:text-white transition-all shadow-lg active:scale-95"
                        >
                            {finishing ? "Procesando..." : isVirtualFlow ? "Finalizar Gestión" : "Finalizar Visita"}
                        </button>

                    </div>
                )}
                <ConfettiBurst onReady={(controller) => setConfettiController(controller)} />
            </div>
        </APIProvider>
    );
};

export default VisitLog;
