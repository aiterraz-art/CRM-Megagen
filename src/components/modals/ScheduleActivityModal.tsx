import { useState, useEffect, useRef } from 'react';
import { X, Calendar, Clock, FileText, CheckCircle2, User } from 'lucide-react';
import { supabase } from '../../services/supabase';
import { googleService } from '../../services/googleService';
import { clearPersistedModalDraft, loadPersistedModalDraft, savePersistedModalDraft } from '../../utils/modalDrafts';

import { notify } from '../../utils/feedback';
interface Profile {
    id: string;
    full_name: string;
    email: string;
    role?: string | null;
}

interface ScheduleActivityModalProps {
    isOpen: boolean;
    onClose: () => void;
    onSaved: () => void;
    preSelectedAssigneeId?: string; // If supervisor was viewing a specific calendar
    editingEvent?: {
        linkedEntityId?: string;
        googleEventId?: string;
        calendarId?: string;
        summary?: string;
        description?: string;
        start?: { dateTime?: string; date?: string };
        end?: { dateTime?: string; date?: string };
    } | null;
}

const SCHEDULE_ACTIVITY_MODAL_STORAGE_KEY = 'schedule-activity-modal';

const ScheduleActivityModal = ({ isOpen, onClose, onSaved, preSelectedAssigneeId, editingEvent }: ScheduleActivityModalProps) => {
    const [loading, setLoading] = useState(false);
    const [sellers, setSellers] = useState<Profile[]>([]);
    const [inviteAll, setInviteAll] = useState(false);
    const [restoredOpen, setRestoredOpen] = useState(false);
    const hasInitializedRef = useRef(false);
    const isEditMode = Boolean(editingEvent?.linkedEntityId);

    const getDefaultEndTime = (time: string) => {
        const [hours, minutes] = time.split(':').map(Number);
        const end = new Date();
        end.setHours(Number.isFinite(hours) ? hours : 9, Number.isFinite(minutes) ? minutes : 0, 0, 0);
        end.setMinutes(end.getMinutes() + 60);
        return `${String(end.getHours()).padStart(2, '0')}:${String(end.getMinutes()).padStart(2, '0')}`;
    };

    const [formData, setFormData] = useState({
        assigneeIds: preSelectedAssigneeId ? [preSelectedAssigneeId] : [] as string[],
        date: new Date().toISOString().split('T')[0],
        time: '09:00',
        endTime: '10:00',
        title: '',
        notes: ''
    });
    const effectiveOpen = isOpen || restoredOpen;
    const storageKey = `${SCHEDULE_ACTIVITY_MODAL_STORAGE_KEY}:${editingEvent?.linkedEntityId || 'new'}:${preSelectedAssigneeId || 'all'}`;

    const roleLabel = (role?: string | null) => {
        const normalizedRole = (role || '').trim().toLowerCase();
        if (normalizedRole === 'manager' || normalizedRole === 'admin') return 'Admin';
        if (normalizedRole === 'jefe') return 'Jefe';
        if (normalizedRole === 'seller') return 'Vendedor';
        return 'Usuario';
    };

    // Fetch potential assignees
    useEffect(() => {
        const fetchSellers = async () => {
            const { data } = await supabase.from('profiles')
                .select('id, full_name, email, role')
                .in('role', ['seller', 'jefe', 'admin', 'manager'])
                .order('full_name');
            if (data) setSellers(data);
        };
        fetchSellers();
    }, []);

    // Reset selection when opening from a specific calendar view
    useEffect(() => {
        if (!effectiveOpen) {
            hasInitializedRef.current = false;
            return;
        }

        if (hasInitializedRef.current) return;
        hasInitializedRef.current = true;

        const buildBaseDraft = () => {
            if (editingEvent) {
                const startValue = editingEvent.start?.dateTime || editingEvent.start?.date || '';
                const endValue = editingEvent.end?.dateTime || editingEvent.end?.date || '';
                const startDate = startValue ? new Date(startValue) : new Date();
                const endDate = endValue ? new Date(endValue) : new Date(startDate.getTime() + 60 * 60 * 1000);

                return {
                    inviteAll: false,
                    formData: {
                        assigneeIds: preSelectedAssigneeId ? [preSelectedAssigneeId] : [],
                        date: startDate.toISOString().split('T')[0],
                        time: `${String(startDate.getHours()).padStart(2, '0')}:${String(startDate.getMinutes()).padStart(2, '0')}`,
                        endTime: `${String(endDate.getHours()).padStart(2, '0')}:${String(endDate.getMinutes()).padStart(2, '0')}`,
                        title: editingEvent.summary || '',
                        notes: editingEvent.description || ''
                    }
                };
            }

            return {
                inviteAll: false,
                formData: {
                    assigneeIds: preSelectedAssigneeId ? [preSelectedAssigneeId] : [],
                    date: new Date().toISOString().split('T')[0],
                    time: '09:00',
                    endTime: '10:00',
                    title: '',
                    notes: ''
                }
            };
        };

        const baseDraft = buildBaseDraft();
        const savedDraft = loadPersistedModalDraft<typeof baseDraft>(storageKey);
        const nextDraft = savedDraft?.data
            ? {
                ...baseDraft,
                ...savedDraft.data,
                formData: {
                    ...baseDraft.formData,
                    ...savedDraft.data.formData
                }
            }
            : baseDraft;

        setInviteAll(nextDraft.inviteAll);
        setFormData(nextDraft.formData);

        if (!isOpen && savedDraft?.isOpen !== false) {
            setRestoredOpen(true);
        }
    }, [editingEvent, effectiveOpen, isOpen, preSelectedAssigneeId, storageKey]);

    useEffect(() => {
        if (!effectiveOpen) return;
        savePersistedModalDraft(storageKey, { inviteAll, formData }, true);
    }, [effectiveOpen, formData, inviteAll, storageKey]);

    const toggleAssignee = (sellerId: string) => {
        setInviteAll(false);
        setFormData(prev => {
            const alreadySelected = prev.assigneeIds.includes(sellerId);
            return {
                ...prev,
                assigneeIds: alreadySelected
                    ? prev.assigneeIds.filter(id => id !== sellerId)
                    : [...prev.assigneeIds, sellerId]
            };
        });
    };

    const selectedRecipients = inviteAll
        ? sellers
        : sellers.filter(seller => formData.assigneeIds.includes(seller.id));

    const selectionLabel = inviteAll
        ? `Equipo completo (${sellers.length})`
        : selectedRecipients.length === 0
            ? 'Sin participantes seleccionados'
            : `${selectedRecipients.length} participante${selectedRecipients.length === 1 ? '' : 's'} seleccionado${selectedRecipients.length === 1 ? '' : 's'}`;

    const handleClose = () => {
        clearPersistedModalDraft(storageKey);
        hasInitializedRef.current = false;
        setRestoredOpen(false);
        onClose();
    };

    if (!effectiveOpen) return null;

    const handleSave = async () => {
        if (!isEditMode && !inviteAll && formData.assigneeIds.length === 0) {
            notify.warning("Debes seleccionar al menos un responsable o usar 'Todos'.");
            return;
        }
        if (!isEditMode && selectedRecipients.length === 0) {
            notify.warning("No hay participantes seleccionados para esta reunión.");
            return;
        }
        if (!formData.title) {
            notify.warning("Debes ingresar un título o motivo.");
            return;
        }

        setLoading(true);
        try {
            // 1. Calculate Timestamps
            const dueDateTime = new Date(`${formData.date}T${formData.time}:00`);
            const endDateTime = new Date(`${formData.date}T${formData.endTime}:00`);
            const isoDue = dueDateTime.toISOString();
            const isoEnd = endDateTime.toISOString();

            if (!(endDateTime.getTime() > dueDateTime.getTime())) {
                notify.warning("La hora de finalización debe ser posterior a la hora de inicio.");
                setLoading(false);
                return;
            }

            const { data: { session } } = await supabase.auth.getSession();
            if (!session) {
                setLoading(false);
                notify.warning("Sesión de usuario no encontrada.");
                return;
            }

            // 2. Insert into tasks
            let insertedTaskIds: string[] = [];
            let googleSyncNote = '';
            let pushSyncNote = '';

            if (isEditMode && editingEvent?.linkedEntityId) {
                const { data: currentTask, error: currentTaskError } = await supabase
                    .from('tasks')
                    .select('id, google_event_id')
                    .eq('id', editingEvent.linkedEntityId)
                    .maybeSingle();

                if (currentTaskError) throw currentTaskError;
                if (!currentTask?.id) throw new Error('No se encontró la reunión a editar.');

                const googleEventId = editingEvent.googleEventId || currentTask.google_event_id || null;
                let updateQuery = supabase
                    .from('tasks')
                    .update({
                        title: formData.title,
                        description: formData.notes,
                        due_date: isoDue,
                        end_date: isoEnd
                    });

                if (googleEventId) {
                    updateQuery = updateQuery.eq('google_event_id', googleEventId);
                } else {
                    updateQuery = updateQuery.eq('id', currentTask.id);
                }

                const { error: updateError } = await updateQuery;
                if (updateError) throw updateError;

                if (googleEventId && editingEvent.calendarId) {
                    try {
                        await googleService.fetchGoogleJson<any>(
                            `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(editingEvent.calendarId)}/events/${encodeURIComponent(googleEventId)}?sendUpdates=all`,
                            {
                                method: 'PATCH',
                                headers: {
                                    'Content-Type': 'application/json'
                                },
                                body: JSON.stringify({
                                    summary: formData.title,
                                    description: formData.notes,
                                    start: { dateTime: isoDue },
                                    end: { dateTime: isoEnd },
                                })
                            }
                        );
                    } catch (gError) {
                        console.error("Google Calendar Update Error:", gError);
                        googleSyncNote = ' (Se actualizó en CRM, pero Google Calendar no aceptó el cambio)';
                    }
                }
            } else {
                const tasksToInsert = selectedRecipients.map((seller) => ({
                    title: formData.title,
                    description: formData.notes,
                    user_id: seller.id,
                    assigned_to: seller.id,
                    assigned_by: session.user.id,
                    status: 'pending',
                    priority: 'medium',
                    due_date: isoDue,
                    end_date: isoEnd
                }));

                const { data, error } = await supabase
                    .from('tasks')
                    .insert(tasksToInsert)
                    .select('id');

                if (error) throw error;
                insertedTaskIds = (data || []).map((task: any) => task.id);

                try {
                    const sessionEmail = (session.user.email || '').trim().toLowerCase();
                    if (!sessionEmail) {
                        googleSyncNote = ' (Sincronización Google omitida)';
                    } else {
                        const attendeeEmails = Array.from(new Set(
                            selectedRecipients
                                .map((seller) => (seller.email || '').trim().toLowerCase())
                                .filter((email) => !!email && email !== sessionEmail)
                        ));

                        const attendees = attendeeEmails.map((email) => ({ email }));
                        const gCalEvent: any = {
                            summary: formData.title,
                            description: `${formData.notes}\n\nAsignado por: ${session.user.email}`,
                            location: 'Reunión / Actividad Interna',
                            start: { dateTime: isoDue },
                            end: { dateTime: isoEnd },
                        };

                        if (attendees.length > 0) {
                            gCalEvent.attendees = attendees;
                        }

                        const gData = await googleService.fetchGoogleJson<any>('https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all', {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json'
                            },
                            body: JSON.stringify(gCalEvent)
                        });

                        if (gData?.id && insertedTaskIds.length > 0) {
                            await supabase
                                .from('tasks')
                                .update({
                                    google_event_id: gData.id,
                                    google_calendar_id: sessionEmail,
                                    google_html_link: gData.htmlLink || null,
                                })
                                .in('id', insertedTaskIds);
                        }
                    }
                } catch (gError) {
                    console.error("Google Calendar Error:", gError);
                    googleSyncNote = ' (Actividad creada, pero Google falló)';
                }

                try {
                    const assignedBy = session.user.user_metadata?.full_name || session.user.email || 'Tu jefatura';
                    const formattedDate = dueDateTime.toLocaleDateString('es-CL', {
                        day: '2-digit',
                        month: '2-digit',
                        year: 'numeric'
                    });
                    const formattedTime = dueDateTime.toLocaleTimeString('es-CL', {
                        hour: '2-digit',
                        minute: '2-digit'
                    });

                    const { error: pushError } = await supabase.functions.invoke('send-meeting-push', {
                        body: {
                            title: 'Nueva reunión agendada',
                            body: `${assignedBy} agendó "${formData.title}" para el ${formattedDate} a las ${formattedTime}.`,
                            url: '/schedule',
                            icon: import.meta.env.VITE_COMPANY_LOGO || '/logo_megagen.png',
                        }
                    });

                    if (pushError) {
                        console.warn('No se pudo disparar push de reunión:', pushError.message);
                        pushSyncNote = ' (Actividad creada, pero push falló)';
                    }
                } catch (pushError: any) {
                    console.warn('Error inesperado enviando push de reunión:', pushError?.message || pushError);
                    pushSyncNote = ' (Actividad creada, pero push falló)';
                }
            }

            onSaved();
            clearPersistedModalDraft(storageKey);
            hasInitializedRef.current = false;
            setRestoredOpen(false);
            onClose();
            // Reset crucial fields
            setInviteAll(false);
            setFormData(p => ({ ...p, assigneeIds: preSelectedAssigneeId ? [preSelectedAssigneeId] : [], time: '09:00', endTime: '10:00', title: '', notes: '' }));
            notify.success(isEditMode
                ? `Reunión actualizada correctamente.${googleSyncNote}`
                : `Actividad asignada correctamente.${googleSyncNote}${pushSyncNote}`);

        } catch (error: any) {
            console.error("Error saving activity:", error);
            notify.error(`Error al ${isEditMode ? 'actualizar' : 'crear'} actividad: ${error.message}`);
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="fixed inset-0 z-[200] bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4" onClick={handleClose}>
            <div
                className="bg-white w-full sm:max-w-md max-h-[92dvh] rounded-t-[2rem] sm:rounded-[2.5rem] shadow-2xl overflow-hidden animate-in zoom-in duration-300 flex flex-col"
                onClick={(event) => event.stopPropagation()}
            >
                <div className="flex justify-between items-center gap-3 px-5 sm:px-8 py-4 sm:py-6 border-b border-gray-100 bg-white">
                    <h3 className="text-xl sm:text-2xl font-black text-gray-900 min-w-0">{isEditMode ? 'Editar Reunión' : 'Asignar Reunión'}</h3>
                    <button onClick={handleClose} className="p-2 hover:bg-gray-100 rounded-full transition-colors"><X size={24} /></button>
                </div>

                <div className="flex-1 overflow-y-auto overscroll-contain px-5 sm:px-8 py-5 sm:py-6 space-y-5">

                    {/* Assignee Selector */}
                    {!isEditMode && (
                        <div className="space-y-2">
                            <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Asignar a</label>
                            <div className="rounded-2xl bg-gray-50 border border-transparent focus-within:bg-white focus-within:border-indigo-500 focus-within:ring-4 focus-within:ring-indigo-500/10 transition-all overflow-hidden">
                                <button
                                    type="button"
                                    onClick={() => setInviteAll((current) => !current)}
                                    className={`w-full flex items-center justify-between px-4 py-4 border-b border-gray-100 transition-colors ${inviteAll ? 'bg-indigo-50 text-indigo-700' : 'text-gray-700 hover:bg-white/70'}`}
                                >
                                    <span className="flex items-center gap-3 font-bold">
                                        <User size={18} className={inviteAll ? 'text-indigo-600' : 'text-gray-400'} />
                                        📢 Invitar a TODOS (Equipo Completo)
                                    </span>
                                    <span className={`w-5 h-5 rounded-md border flex items-center justify-center text-[10px] font-black ${inviteAll ? 'bg-indigo-600 border-indigo-600 text-white' : 'border-gray-300 text-transparent'}`}>
                                        ✓
                                    </span>
                                </button>
                                <div className="max-h-52 overflow-y-auto divide-y divide-gray-100">
                                    {sellers.map((seller) => {
                                        const isSelected = inviteAll || formData.assigneeIds.includes(seller.id);
                                        return (
                                            <button
                                                key={seller.id}
                                                type="button"
                                                onClick={() => toggleAssignee(seller.id)}
                                                className={`w-full flex items-center justify-between px-4 py-3 text-left transition-colors ${isSelected && !inviteAll ? 'bg-white text-indigo-700' : 'text-gray-700 hover:bg-white/70'} ${inviteAll ? 'opacity-60' : ''}`}
                                            >
                                                <span className="min-w-0">
                                                    <span className="block font-bold break-words">{seller.full_name || seller.email}</span>
                                                    <span className="block text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                                                        {roleLabel(seller.role)}
                                                    </span>
                                                </span>
                                                <span className={`w-5 h-5 rounded-md border flex items-center justify-center text-[10px] font-black ${isSelected ? 'bg-indigo-600 border-indigo-600 text-white' : 'border-gray-300 text-transparent'}`}>
                                                    ✓
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                            <p className="text-[11px] text-gray-500 font-bold ml-1">{selectionLabel}</p>
                            {!inviteAll && selectedRecipients.length > 0 && (
                                <div className="flex flex-wrap gap-2">
                                    {selectedRecipients.map((seller) => (
                                        <span key={seller.id} className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-indigo-50 text-indigo-700 text-[11px] font-black">
                                            {seller.full_name || seller.email}
                                        </span>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    <div className="space-y-2">
                        <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Motivo / Título</label>
                        <div className="relative">
                            <FileText className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" size={18} />
                            <input
                                type="text"
                                className="w-full pl-12 pr-4 py-4 bg-gray-50 border-transparent focus:bg-white focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-bold text-gray-700 outline-none"
                                value={formData.title}
                                onChange={e => setFormData({ ...formData, title: e.target.value })}
                                placeholder="Ej: Reunión de Feedback"
                            />
                        </div>
                    </div>

                    <div className="space-y-2">
                        <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Fecha</label>
                        <div className="relative">
                            <Calendar className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" size={18} />
                            <input
                                type="date"
                                className="w-full pl-12 pr-4 py-4 bg-gray-50 border-transparent focus:bg-white focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-bold text-gray-700 outline-none"
                                value={formData.date}
                                onChange={e => setFormData({ ...formData, date: e.target.value })}
                            />
                        </div>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                        <div className="space-y-2">
                            <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Hora Inicio</label>
                            <div className="relative">
                                <Clock className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" size={18} />
                                <input
                                    type="time"
                                    className="w-full pl-12 pr-4 py-4 bg-gray-50 border-transparent focus:bg-white focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-bold text-gray-700 outline-none"
                                    value={formData.time}
                                    onChange={e => {
                                        const nextTime = e.target.value;
                                        setFormData(prev => {
                                            const next = { ...prev, time: nextTime };
                                            if (!prev.endTime || prev.endTime <= nextTime) {
                                                next.endTime = getDefaultEndTime(nextTime);
                                            }
                                            return next;
                                        });
                                    }}
                                />
                            </div>
                        </div>
                        <div className="space-y-2">
                            <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Hora Fin</label>
                            <div className="relative">
                                <Clock className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" size={18} />
                                <input
                                    type="time"
                                    className="w-full pl-12 pr-4 py-4 bg-gray-50 border-transparent focus:bg-white focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-bold text-gray-700 outline-none"
                                    value={formData.endTime}
                                    onChange={e => setFormData({ ...formData, endTime: e.target.value })}
                                />
                            </div>
                        </div>
                    </div>

                    <div className="space-y-2">
                        <label className="text-xs font-black text-gray-400 uppercase tracking-widest ml-1">Notas (Opcional)</label>
                        <textarea
                            rows={3}
                            placeholder="Detalles sobre la reunión..."
                            className="w-full p-4 bg-gray-50 border-transparent focus:bg-white focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none resize-none"
                            value={formData.notes}
                            onChange={e => setFormData({ ...formData, notes: e.target.value })}
                        />
                    </div>
                </div>

                <div className="border-t border-gray-100 px-5 sm:px-8 py-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:pb-4 flex flex-col-reverse gap-2 sm:flex-row sm:gap-4 bg-white">
                    <button
                        onClick={handleClose}
                        className="flex-1 py-4 font-bold text-gray-400 hover:text-gray-600 transition-colors"
                    >
                        Cerrar
                    </button>
                    <button
                        onClick={handleSave}
                        disabled={loading}
                        className="flex-1 bg-indigo-600 text-white py-4 rounded-2xl font-black shadow-xl shadow-indigo-200 hover:bg-indigo-700 active:scale-95 transition-all disabled:opacity-50 flex items-center justify-center"
                    >
                        {loading ? 'Guardando...' : <><CheckCircle2 className="mr-2" size={20} /> {isEditMode ? 'Guardar cambios' : 'Asignar'}</>}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default ScheduleActivityModal;
