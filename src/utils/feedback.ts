/**
 * Avisos y confirmaciones de la aplicacion.
 *
 * Reemplaza a window.alert y window.confirm, que bloquean la pestana, no se pueden
 * estilizar y en celulares muestran el dominio en vez del nombre del CRM. Se puede
 * llamar desde cualquier parte (componentes, utilidades, servicios); el componente
 * FeedbackHost, montado una sola vez en la raiz, es quien los dibuja.
 *
 * Si FeedbackHost no esta montado se usan los dialogos nativos, para no perder nunca
 * un mensaje.
 */

export type NotifyTone = 'success' | 'error' | 'warning' | 'info';

export type ToastItem = {
    id: number;
    tone: NotifyTone;
    message: string;
    durationMs: number;
};

export type ConfirmOptions = {
    title?: string;
    message: string;
    confirmLabel?: string;
    cancelLabel?: string;
    /** Boton rojo para acciones que borran, cancelan o no se pueden deshacer. */
    destructive?: boolean;
};

export type ConfirmRequest = Required<Omit<ConfirmOptions, 'title'>> & {
    id: number;
    title: string | null;
    /** Solo un boton: aviso que hay que leer antes de seguir. */
    acknowledgeOnly: boolean;
    resolve: (accepted: boolean) => void;
};

type FeedbackState = {
    toasts: ToastItem[];
    dialogs: ConfirmRequest[];
};

const MAX_VISIBLE_TOASTS = 4;
const DESTRUCTIVE_PATTERN = /\b(eliminar|borrar|cancelar|deshabilitar|quitar|archivar|forzar|desactivar)\b/i;

let state: FeedbackState = { toasts: [], dialogs: [] };
let nextId = 1;
let hostMounted = 0;
const listeners = new Set<() => void>();

const emit = (next: FeedbackState) => {
    state = next;
    listeners.forEach((listener) => listener());
};

export const feedbackStore = {
    subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    },
    getSnapshot: () => state,
    registerHost() {
        hostMounted += 1;
        return () => {
            hostMounted = Math.max(0, hostMounted - 1);
        };
    },
    dismissToast(id: number) {
        emit({ ...state, toasts: state.toasts.filter((toast) => toast.id !== id) });
    },
    settleDialog(id: number, accepted: boolean) {
        const dialog = state.dialogs.find((item) => item.id === id);
        if (!dialog) return;
        emit({ ...state, dialogs: state.dialogs.filter((item) => item.id !== id) });
        dialog.resolve(accepted);
    },
};

const toMessage = (value: unknown): string => {
    if (value instanceof Error) return value.message;
    if (typeof value === 'string') return value;
    if (value === null || value === undefined) return '';
    return String(value);
};

const durationFor = (tone: NotifyTone, message: string) => {
    const base = tone === 'error' ? 8000 : tone === 'warning' ? 6500 : 4500;
    // Mensajes largos (listas de errores de importacion, etc.) necesitan mas tiempo.
    return Math.min(base + message.length * 35, 20000);
};

const pushToast = (tone: NotifyTone, value: unknown) => {
    const message = toMessage(value).trim();
    if (!message) return;

    if (hostMounted === 0) {
        window.alert(message);
        return;
    }

    // Un mismo mensaje repetido (doble clic, reintentos) se reemplaza en vez de apilarse.
    const others = state.toasts.filter((toast) => !(toast.tone === tone && toast.message === message));
    const toast: ToastItem = { id: nextId++, tone, message, durationMs: durationFor(tone, message) };
    emit({ ...state, toasts: [...others, toast].slice(-MAX_VISIBLE_TOASTS) });
};

export const notify = {
    success: (message: unknown) => pushToast('success', message),
    error: (message: unknown) => pushToast('error', message),
    warning: (message: unknown) => pushToast('warning', message),
    info: (message: unknown) => pushToast('info', message),
};

const openDialog = (options: ConfirmOptions, acknowledgeOnly: boolean): Promise<boolean> => {
    const message = options.message.trim();

    if (hostMounted === 0) {
        if (acknowledgeOnly) {
            window.alert(message);
            return Promise.resolve(true);
        }
        return Promise.resolve(window.confirm(message));
    }

    return new Promise<boolean>((resolve) => {
        const dialog: ConfirmRequest = {
            id: nextId++,
            title: options.title?.trim() || null,
            message,
            confirmLabel: options.confirmLabel ?? (acknowledgeOnly ? 'Entendido' : 'Sí, continuar'),
            cancelLabel: options.cancelLabel ?? 'No, volver',
            destructive: options.destructive ?? (!acknowledgeOnly && DESTRUCTIVE_PATTERN.test(message)),
            acknowledgeOnly,
            resolve,
        };
        emit({ ...state, dialogs: [...state.dialogs, dialog] });
    });
};

/** Pide confirmacion. Resuelve true si el usuario acepta. */
export const confirmAction = (options: string | ConfirmOptions): Promise<boolean> =>
    openDialog(typeof options === 'string' ? { message: options } : options, false);

/** Aviso que el usuario debe cerrar antes de seguir (por ejemplo, antes de redirigir). */
export const showMessage = async (options: string | ConfirmOptions): Promise<void> => {
    await openDialog(typeof options === 'string' ? { message: options } : options, true);
};
