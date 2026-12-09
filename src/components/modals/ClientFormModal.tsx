import React, { useState, useEffect, useRef } from 'react';
import { supabase } from '../../services/supabase';
import { X, Building2, User, Phone, Mail, MapPin, FileText, CheckCircle2 } from 'lucide-react';
import { Database } from '../../types/supabase';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import { is3DentalCompany } from '../../utils/companyConfig';
import { clearPersistedModalDraft, loadPersistedModalDraft, savePersistedModalDraft } from '../../utils/modalDrafts';

import { notify } from '../../utils/feedback';
type Client = Database['public']['Tables']['clients']['Row'];

interface ClientFormModalProps {
    isOpen: boolean;
    onClose: () => void;
    onSave: (client: Partial<Client>) => Promise<void>;
    initialData?: Partial<Client> | null;

    title?: string;
    persistenceKey?: string; // Optional key for localStorage persistence
}

const DEFAULT_FORM_DATA = {
    name: '',
    purchase_contact: '',
    rut: '',
    phone: '',
    email: '',
    address: '',
    // True only when the address came from a Google Maps suggestion (or is an
    // existing client's saved address left untouched), so every address is normalized.
    addressVerified: false,
    office: '',
    lat: 0,
    lng: 0,
    notes: '',
    giro: '',
    comuna: '',
    doctor_specialty: '',
    scanner_type: '',
    printer_type: '',
    implant_systems: '',
    laboratory_partner: ''
};

const buildClientFormData = (initialData?: Partial<Client> | null) => ({
    ...DEFAULT_FORM_DATA,
    name: initialData?.name || '',
    purchase_contact: initialData?.purchase_contact || '',
    rut: initialData?.rut || '',
    phone: initialData?.phone || '',
    email: initialData?.email || '',
    address: initialData?.address || '',
    addressVerified: Boolean(initialData?.address),
    office: initialData?.office || '',
    lat: initialData?.lat || 0,
    lng: initialData?.lng || 0,
    notes: initialData?.notes || '',
    giro: initialData?.giro || '',
    comuna: initialData?.comuna || '',
    doctor_specialty: initialData?.doctor_specialty || '',
    scanner_type: initialData?.scanner_type || '',
    printer_type: initialData?.printer_type || '',
    implant_systems: initialData?.implant_systems || '',
    laboratory_partner: initialData?.laboratory_partner || ''
});

const ClientFormModal: React.FC<ClientFormModalProps> = ({ isOpen, onClose, onSave, initialData, title, persistenceKey }) => {
    const [formData, setFormData] = useState(() => buildClientFormData(initialData));
    const [loading, setLoading] = useState(false);
    const [restoredOpen, setRestoredOpen] = useState(false);
    const placesLib = useMapsLibrary('places');
    const inputRef = useRef<HTMLInputElement>(null);
    const hasInitializedRef = useRef(false);
    const show3DentalClientFields = is3DentalCompany();
    const effectiveOpen = isOpen || restoredOpen;

    useEffect(() => {
        if (!effectiveOpen) {
            hasInitializedRef.current = false;
            return;
        }

        if (hasInitializedRef.current) return;
        hasInitializedRef.current = true;

        const savedDraft = persistenceKey ? loadPersistedModalDraft<typeof DEFAULT_FORM_DATA>(persistenceKey) : null;
        if (savedDraft?.data) {
            setFormData({ ...buildClientFormData(initialData), ...savedDraft.data });
            if (!isOpen && savedDraft.isOpen !== false) {
                setRestoredOpen(true);
            }
            return;
        }

        setFormData(buildClientFormData(initialData));
    }, [effectiveOpen, initialData, isOpen, persistenceKey]);

    useEffect(() => {
        if (!persistenceKey || !effectiveOpen) return;
        savePersistedModalDraft(persistenceKey, formData, true);
    }, [effectiveOpen, formData, persistenceKey]);

    useEffect(() => {
        if (!placesLib || !inputRef.current || !effectiveOpen) return;

        const autocomplete = new placesLib.Autocomplete(inputRef.current, {
            fields: ['geometry', 'formatted_address', 'address_components'],
            componentRestrictions: { country: 'cl' }
        });

        autocomplete.addListener('place_changed', () => {
            const place = autocomplete.getPlace();
            if (place.geometry?.location && place.formatted_address) {
                const lat = place.geometry.location.lat();
                const lng = place.geometry.location.lng();
                const address = place.formatted_address || '';

                // Extract Comuna if possible (administrative_area_level_3 or locality)
                let comuna = '';
                place.address_components?.forEach(comp => {
                    if (comp.types.includes('administrative_area_level_3') || comp.types.includes('locality')) {
                        comuna = comp.long_name;
                    }
                });

                setFormData(prev => ({ ...prev, address, addressVerified: true, lat, lng, comuna: comuna || prev.comuna }));
            }
        });
    }, [effectiveOpen, placesLib]);

    const handleClose = () => {
        if (persistenceKey) {
            clearPersistedModalDraft(persistenceKey);
        }
        hasInitializedRef.current = false;
        setRestoredOpen(false);
        onClose();
    };

    const handleChange = (field: string, value: any) => {
        setFormData(prev => ({ ...prev, [field]: value }));
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!formData.addressVerified) {
            notify.warning('⚠️ Selecciona la dirección desde las sugerencias de Google Maps.\n\nEscribe la calle y número, y elige una opción de la lista. Oficina, depto o edificio van en "Información adicional".');
            inputRef.current?.focus();
            return;
        }
        setLoading(true);
        try {
            const { addressVerified: _addressVerified, ...clientData } = formData;
            await onSave(clientData);
            if (persistenceKey) clearPersistedModalDraft(persistenceKey);
            hasInitializedRef.current = false;
            setRestoredOpen(false);
            onClose();
        } catch (error) {
            console.error("Error saving client:", error);
            notify.error("Error al guardar cliente. Revisa los datos.");
        } finally {
            setLoading(false);
        }
    };

    if (!effectiveOpen) return null;

    return (
        <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center sm:p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
            <div className="bg-white w-full sm:max-w-2xl rounded-t-[2rem] sm:rounded-[2.5rem] shadow-2xl flex flex-col max-h-[92dvh] sm:max-h-[90vh] animate-in zoom-in-95 duration-300">
                <div className="p-5 sm:p-8 border-b border-gray-100 flex justify-between items-center gap-3 bg-gray-50/50 rounded-t-[2rem] sm:rounded-t-[2.5rem] shrink-0">
                    <div className="min-w-0">
                        <h3 className="text-xl sm:text-2xl font-black text-gray-900">{title || 'Datos del Cliente'}</h3>
                        <p className="text-gray-400 font-bold text-xs uppercase tracking-wider mt-1">Completa la ficha técnica</p>
                    </div>
                    <button onClick={handleClose} className="p-2 hover:bg-gray-200 rounded-full transition-colors">
                        <X size={24} className="text-gray-400" />
                    </button>
                </div>

                <form onSubmit={handleSubmit} className="p-5 sm:p-8 overflow-y-auto overscroll-contain space-y-6 min-h-0">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
                        {/* Name (Clinic) */}
                        <div className="space-y-2 md:col-span-2">
                            <label className="text-xs font-black text-gray-400 uppercase tracking-widest pl-1">Nombre Clínica / Razón Social <span className="text-red-500">*</span></label>
                            <div className="relative group">
                                <Building2 className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-300 group-focus-within:text-indigo-500 transition-colors" size={18} />
                                <input
                                    type="text"
                                    required
                                    value={formData.name}
                                    onChange={(e) => handleChange('name', e.target.value)}
                                    className="w-full pl-10 pr-4 py-3 bg-gray-50 border border-transparent rounded-xl font-bold text-gray-900 focus:bg-white focus:ring-2 focus:ring-indigo-100 focus:border-indigo-200 outline-none transition-all placeholder:font-medium placeholder:text-gray-300"
                                    placeholder="Ej. Clínica Dental Sonrisas"
                                />
                            </div>
                        </div>

                        {/* RUT */}
                        <div className="space-y-2">
                            <label className="text-xs font-black text-gray-400 uppercase tracking-widest pl-1">RUT Empresa <span className="text-red-500">*</span></label>
                            <div className="relative group">
                                <FileText className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-300 group-focus-within:text-indigo-500 transition-colors" size={18} />
                                <input
                                    type="text"
                                    required
                                    value={formData.rut}
                                    onChange={(e) => handleChange('rut', e.target.value)}
                                    className="w-full pl-10 pr-4 py-3 bg-gray-50 border border-transparent rounded-xl font-bold text-gray-900 focus:bg-white focus:ring-2 focus:ring-indigo-100 focus:border-indigo-200 outline-none transition-all placeholder:font-medium placeholder:text-gray-300"
                                    placeholder="Ej. 76.123.456-K"
                                />
                            </div>
                        </div>

                        {/* Giro */}
                        <div className="space-y-2">
                            <label className="text-xs font-black text-gray-400 uppercase tracking-widest pl-1">Giro</label>
                            <input
                                type="text"
                                value={formData.giro}
                                onChange={(e) => handleChange('giro', e.target.value)}
                                className="w-full px-4 py-3 bg-gray-50 border border-transparent rounded-xl font-bold text-gray-900 focus:bg-white focus:ring-2 focus:ring-indigo-100 focus:border-indigo-200 outline-none transition-all placeholder:font-medium placeholder:text-gray-300"
                                placeholder="Ej. Servicios Odontológicos"
                            />
                        </div>

                        {/* Contact / Doctor */}
                        <div className="space-y-2 md:col-span-2">
                            <label className="text-xs font-black text-gray-400 uppercase tracking-widest pl-1">Contacto de Compra (Dr/Encargado)</label>
                            <div className="relative group">
                                <User className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-300 group-focus-within:text-indigo-500 transition-colors" size={18} />
                                <input
                                    type="text"
                                    value={formData.purchase_contact}
                                    onChange={(e) => handleChange('purchase_contact', e.target.value)}
                                    className="w-full pl-10 pr-4 py-3 bg-gray-50 border border-transparent rounded-xl font-bold text-gray-900 focus:bg-white focus:ring-2 focus:ring-indigo-100 focus:border-indigo-200 outline-none transition-all placeholder:font-medium placeholder:text-gray-300"
                                    placeholder="Ej. Dr. Juan Pérez"
                                />
                            </div>
                        </div>

                        {/* Phone */}
                        <div className="space-y-2">
                            <label className="text-xs font-black text-gray-400 uppercase tracking-widest pl-1">Teléfono <span className="text-red-500">*</span></label>
                            <div className="relative group">
                                <Phone className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-300 group-focus-within:text-indigo-500 transition-colors" size={18} />
                                <input
                                    type="tel"
                                    required
                                    value={formData.phone}
                                    onChange={(e) => handleChange('phone', e.target.value)}
                                    className="w-full pl-10 pr-4 py-3 bg-gray-50 border border-transparent rounded-xl font-bold text-gray-900 focus:bg-white focus:ring-2 focus:ring-indigo-100 focus:border-indigo-200 outline-none transition-all placeholder:font-medium placeholder:text-gray-300"
                                    placeholder="+56 9 ..."
                                />
                            </div>
                        </div>

                        {/* Email */}
                        <div className="space-y-2">
                            <label className="text-xs font-black text-gray-400 uppercase tracking-widest pl-1">Email <span className="text-red-500">*</span></label>
                            <div className="relative group">
                                <Mail className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-300 group-focus-within:text-indigo-500 transition-colors" size={18} />
                                <input
                                    type="email"
                                    required
                                    value={formData.email}
                                    onChange={(e) => handleChange('email', e.target.value)}
                                    className="w-full pl-10 pr-4 py-3 bg-gray-50 border border-transparent rounded-xl font-bold text-gray-900 focus:bg-white focus:ring-2 focus:ring-indigo-100 focus:border-indigo-200 outline-none transition-all placeholder:font-medium placeholder:text-gray-300"
                                    placeholder="contacto@clinica.cl"
                                />
                            </div>
                        </div>

                        {/* Address (Google Maps) */}
                        <div className="space-y-2">
                            <label className="text-xs font-black text-gray-400 uppercase tracking-widest pl-1">Dirección (Búsqueda GPS) <span className="text-red-500">*</span></label>
                            <div className="relative group">
                                <MapPin className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-300 group-focus-within:text-indigo-500 transition-colors" size={18} />
                                <input
                                    ref={inputRef}
                                    type="text"
                                    required
                                    value={formData.address}
                                    onChange={(e) => setFormData(prev => ({ ...prev, address: e.target.value, addressVerified: false }))}
                                    onKeyDown={(e) => {
                                        // Enter picks the highlighted suggestion; don't let it submit the form.
                                        if (e.key === 'Enter') e.preventDefault();
                                    }}
                                    className="w-full pl-10 pr-4 py-3 bg-gray-50 border border-transparent rounded-xl font-bold text-gray-900 focus:bg-white focus:ring-2 focus:ring-indigo-100 focus:border-indigo-200 outline-none transition-all placeholder:font-medium placeholder:text-gray-300"
                                    placeholder="Buscar dirección en Google Maps..."
                                />
                            </div>
                            {formData.addressVerified ? (
                                <p className="pl-1 text-xs font-bold text-emerald-600">✓ Dirección verificada en Google Maps</p>
                            ) : formData.address.trim() ? (
                                <p className="pl-1 text-xs font-bold text-amber-600">Selecciona una dirección de la lista de sugerencias</p>
                            ) : null}
                        </div>

                        {/* Office / Dept */}
                        <div className="space-y-2">
                            <label className="text-xs font-black text-gray-400 uppercase tracking-widest pl-1">Información adicional</label>
                            <input
                                type="text"
                                value={formData.office}
                                onChange={(e) => handleChange('office', e.target.value)}
                                className="w-full px-4 py-3 bg-gray-50 border border-transparent rounded-xl font-bold text-gray-900 focus:bg-white focus:ring-2 focus:ring-indigo-100 focus:border-indigo-200 outline-none transition-all placeholder:font-medium placeholder:text-gray-300"
                                placeholder="Ej. Of 402, Torre B, Edificio Costanera"
                            />
                        </div>

                        {/* Comuna */}
                        <div className="space-y-2">
                            <label className="text-xs font-black text-gray-400 uppercase tracking-widest pl-1">Comuna</label>
                            <input
                                type="text"
                                value={formData.comuna}
                                onChange={(e) => handleChange('comuna', e.target.value)}
                                className="w-full px-4 py-3 bg-gray-50 border border-transparent rounded-xl font-bold text-gray-900 focus:bg-white focus:ring-2 focus:ring-indigo-100 focus:border-indigo-200 outline-none transition-all placeholder:font-medium placeholder:text-gray-300"
                                placeholder="Ej. Providencia"
                            />
                        </div>

                        {show3DentalClientFields && (
                            <>
                                <div className="space-y-2">
                                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest pl-1">Especialidad</label>
                                    <input
                                        type="text"
                                        value={formData.doctor_specialty}
                                        onChange={(e) => handleChange('doctor_specialty', e.target.value)}
                                        className="w-full px-4 py-3 bg-gray-50 border border-transparent rounded-xl font-bold text-gray-900 focus:bg-white focus:ring-2 focus:ring-indigo-100 focus:border-indigo-200 outline-none transition-all placeholder:font-medium placeholder:text-gray-300"
                                        placeholder="Ej. Ortodoncia"
                                    />
                                </div>

                                <div className="space-y-2">
                                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest pl-1">Escáner</label>
                                    <input
                                        type="text"
                                        value={formData.scanner_type}
                                        onChange={(e) => handleChange('scanner_type', e.target.value)}
                                        className="w-full px-4 py-3 bg-gray-50 border border-transparent rounded-xl font-bold text-gray-900 focus:bg-white focus:ring-2 focus:ring-indigo-100 focus:border-indigo-200 outline-none transition-all placeholder:font-medium placeholder:text-gray-300"
                                        placeholder="Ej. Medit i700"
                                    />
                                </div>

                                <div className="space-y-2">
                                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest pl-1">Impresora</label>
                                    <input
                                        type="text"
                                        value={formData.printer_type}
                                        onChange={(e) => handleChange('printer_type', e.target.value)}
                                        className="w-full px-4 py-3 bg-gray-50 border border-transparent rounded-xl font-bold text-gray-900 focus:bg-white focus:ring-2 focus:ring-indigo-100 focus:border-indigo-200 outline-none transition-all placeholder:font-medium placeholder:text-gray-300"
                                        placeholder="Ej. Formlabs 4B"
                                    />
                                </div>

                                <div className="space-y-2">
                                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest pl-1">Implantes que usa</label>
                                    <input
                                        type="text"
                                        value={formData.implant_systems}
                                        onChange={(e) => handleChange('implant_systems', e.target.value)}
                                        className="w-full px-4 py-3 bg-gray-50 border border-transparent rounded-xl font-bold text-gray-900 focus:bg-white focus:ring-2 focus:ring-indigo-100 focus:border-indigo-200 outline-none transition-all placeholder:font-medium placeholder:text-gray-300"
                                        placeholder="Ej. Straumann, Neodent"
                                    />
                                </div>

                                <div className="space-y-2 md:col-span-2">
                                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest pl-1">Laboratorio con el que trabaja</label>
                                    <input
                                        type="text"
                                        value={formData.laboratory_partner}
                                        onChange={(e) => handleChange('laboratory_partner', e.target.value)}
                                        className="w-full px-4 py-3 bg-gray-50 border border-transparent rounded-xl font-bold text-gray-900 focus:bg-white focus:ring-2 focus:ring-indigo-100 focus:border-indigo-200 outline-none transition-all placeholder:font-medium placeholder:text-gray-300"
                                        placeholder="Ej. Laboratorio Dental XYZ"
                                    />
                                </div>
                            </>
                        )}

                    </div>
                </form>

                <div className="p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:p-8 border-t border-gray-100 bg-gray-50/50 sm:rounded-b-[2.5rem] flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-end sm:gap-0 sm:space-x-4 shrink-0">
                    <button
                        onClick={handleClose}
                        className="w-full sm:w-auto px-6 py-4 rounded-xl font-black text-gray-500 hover:bg-gray-200 transition-all uppercase text-xs tracking-widest"
                        disabled={loading}
                    >
                        Cancelar
                    </button>
                    <button
                        onClick={handleSubmit}
                        className="px-8 py-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-black shadow-lg shadow-indigo-200 active:scale-95 transition-all uppercase text-xs tracking-widest flex items-center justify-center w-full sm:w-auto"
                        disabled={loading}
                    >
                        {loading ? 'Guardando...' : 'Guardar y Continuar'} <CheckCircle2 size={16} className="ml-2" />
                    </button>
                </div>
            </div>
        </div>
    );
};

export default ClientFormModal;
