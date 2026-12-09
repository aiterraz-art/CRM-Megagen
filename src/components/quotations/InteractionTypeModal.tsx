import { CheckCircle2, MapPin, MessageSquare, Phone, User } from 'lucide-react';

export type QuotationInteractionType = 'Presencial' | 'WhatsApp' | 'Teléfono';

type InteractionTypeModalProps = {
    selected: QuotationInteractionType;
    hasOnSiteVisit: boolean;
    submitting: boolean;
    error: string | null;
    onSelect: (type: QuotationInteractionType) => void;
    onBack: () => void;
    onSubmit: () => void;
};

/** Ultimo paso al crear una cotizacion: como se atendio al cliente. */
const InteractionTypeModal = ({
    selected,
    hasOnSiteVisit,
    submitting,
    error,
    onSelect,
    onBack,
    onSubmit,
}: InteractionTypeModalProps) => (
        <div className="fixed inset-0 z-[2200] bg-black/80 backdrop-blur-md flex items-end sm:items-center justify-center sm:p-4">
            <div className="bg-white w-full sm:max-w-sm rounded-t-[2rem] sm:rounded-[2.5rem] shadow-2xl max-h-[92dvh] overflow-y-auto overscroll-contain p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:p-8 animate-in zoom-in duration-300">
                <div className="text-center space-y-4">
                    <div className="w-14 h-14 sm:w-16 sm:h-16 bg-indigo-50 rounded-2xl flex items-center justify-center mx-auto mb-4 sm:mb-6 text-indigo-600">
                        <MapPin size={32} />
                    </div>
                    <h3 className="text-xl sm:text-2xl font-black text-gray-900 leading-tight">¿Cómo se realizó esta atención?</h3>
                    <p className="text-gray-400 font-medium text-sm">Capturaremos tu ubicación actual para el registro.</p>
                </div>

                <div className="mt-6 sm:mt-8 space-y-3">
                    {[
                        { id: 'Presencial', icon: <User size={18} />, desc: 'Visita en clínica', disabled: !hasOnSiteVisit },
                        { id: 'WhatsApp', icon: <MessageSquare size={18} />, desc: 'Conversación digital', disabled: false },
                        { id: 'Teléfono', icon: <Phone size={18} />, desc: 'Llamada comercial', disabled: false }
                    ].map((type) => (
                        <button
                            key={type.id}
                            disabled={type.disabled}
                            onClick={() => onSelect(type.id as QuotationInteractionType)}
                            className={`w-full p-4 rounded-2xl border-2 flex items-center justify-between transition-all ${selected === type.id ? 'border-indigo-600 bg-indigo-50/50 shadow-inner' : 'border-gray-100 bg-white'} ${!type.disabled && selected !== type.id ? 'hover:border-indigo-200' : ''} ${type.disabled ? 'opacity-50 cursor-not-allowed bg-gray-50' : ''}`}
                        >
                            <div className="flex items-center">
                                <div className={`p-2 rounded-xl mr-3 ${selected === type.id ? 'bg-indigo-600 text-white' : 'bg-gray-50 text-gray-400'}`}>
                                    {type.icon}
                                </div>
                                <div className="text-left">
                                    <p className={`font-bold text-sm ${selected === type.id ? 'text-indigo-900' : 'text-gray-700'}`}>{type.id}</p>
                                    <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest">{type.desc}</p>
                                </div>
                            </div>
                            {selected === type.id && <CheckCircle2 size={18} className="text-indigo-600" />}
                        </button>
                    ))}
                </div>

                    {error && (
                        <div className="mt-5 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-left">
                            <p className="text-xs font-black uppercase tracking-[0.2em] text-red-500">Revisa antes de generar</p>
                            <p className="mt-1 text-sm font-semibold text-red-700">{error}</p>
                        </div>
                    )}

                <div className="mt-6 sm:mt-8 flex gap-3">
                    <button
                        onClick={onBack}
                        className="flex-1 py-4 text-gray-400 font-bold text-sm hover:text-gray-600"
                    >
                        Volver
                    </button>
                    <button
                        onClick={onSubmit}
                        disabled={submitting}
                        className="flex-[2] bg-indigo-600 text-white py-4 rounded-2xl font-black text-sm shadow-xl active:scale-95 transition-all"
                    >
                        {submitting ? 'Guardando...' : 'Generar Ahora'}
                    </button>
                </div>
            </div>
        </div>
);

export default InteractionTypeModal;
