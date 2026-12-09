import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { feedbackStore, type ConfirmRequest, type NotifyTone, type ToastItem } from '../utils/feedback';

const TONE_STYLES: Record<NotifyTone, { icon: typeof Info; box: string; iconBox: string }> = {
    success: { icon: CheckCircle2, box: 'border-emerald-200', iconBox: 'bg-emerald-100 text-emerald-600' },
    error: { icon: XCircle, box: 'border-red-200', iconBox: 'bg-red-100 text-red-600' },
    warning: { icon: AlertTriangle, box: 'border-amber-200', iconBox: 'bg-amber-100 text-amber-600' },
    info: { icon: Info, box: 'border-sky-200', iconBox: 'bg-sky-100 text-sky-600' },
};

const Toast = ({ toast }: { toast: ToastItem }) => {
    const remainingRef = useRef(toast.durationMs);
    const startedAtRef = useRef(Date.now());
    const timerRef = useRef<number | null>(null);

    const stop = () => {
        if (timerRef.current === null) return;
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
        remainingRef.current -= Date.now() - startedAtRef.current;
    };

    const start = () => {
        if (timerRef.current !== null) return;
        startedAtRef.current = Date.now();
        timerRef.current = window.setTimeout(
            () => feedbackStore.dismissToast(toast.id),
            Math.max(remainingRef.current, 1500),
        );
    };

    useEffect(() => {
        start();
        return stop;
    }, [toast.id]);

    const style = TONE_STYLES[toast.tone];
    const Icon = style.icon;

    return (
        <div
            role={toast.tone === 'error' ? 'alert' : 'status'}
            onMouseEnter={stop}
            onMouseLeave={start}
            className={`pointer-events-auto w-full rounded-2xl border ${style.box} bg-white shadow-xl p-3.5 flex items-start gap-3`}
        >
            <div className={`w-8 h-8 rounded-xl ${style.iconBox} flex items-center justify-center shrink-0`}>
                <Icon size={17} />
            </div>
            <p className="flex-1 min-w-0 text-sm text-gray-800 whitespace-pre-line break-words pt-1.5 max-h-64 overflow-y-auto">
                {toast.message}
            </p>
            <button
                type="button"
                onClick={() => feedbackStore.dismissToast(toast.id)}
                className="p-1 -mr-1 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 shrink-0"
                aria-label="Cerrar aviso"
            >
                <X size={16} />
            </button>
        </div>
    );
};

const Dialog = ({ dialog }: { dialog: ConfirmRequest }) => {
    const confirmRef = useRef<HTMLButtonElement>(null);
    const cancelRef = useRef<HTMLButtonElement>(null);

    useLayoutEffect(() => {
        // En acciones destructivas el foco queda en "volver" para que un Enter no borre nada.
        (dialog.destructive ? cancelRef.current : confirmRef.current)?.focus();
    }, [dialog.destructive]);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                feedbackStore.settleDialog(dialog.id, dialog.acknowledgeOnly);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [dialog.id, dialog.acknowledgeOnly]);

    const Icon = dialog.destructive ? AlertTriangle : dialog.acknowledgeOnly ? Info : AlertTriangle;
    const iconBox = dialog.destructive ? 'bg-red-100 text-red-600' : dialog.acknowledgeOnly ? 'bg-sky-100 text-sky-600' : 'bg-amber-100 text-amber-600';
    const confirmClass = dialog.destructive
        ? 'bg-red-600 hover:bg-red-700 focus-visible:ring-red-300'
        : 'bg-dental-600 hover:bg-dental-700 focus-visible:ring-dental-300';

    return (
        <div className="fixed inset-0 z-[10010] flex items-end sm:items-center justify-center p-4 bg-gray-900/50">
            <div
                role="alertdialog"
                aria-modal="true"
                aria-labelledby={`feedback-dialog-${dialog.id}`}
                className="w-full max-w-md rounded-2xl bg-white shadow-2xl p-5"
            >
                <div className="flex items-start gap-3">
                    <div className={`w-10 h-10 rounded-xl ${iconBox} flex items-center justify-center shrink-0`}>
                        <Icon size={20} />
                    </div>
                    <div className="flex-1 min-w-0 pt-1">
                        {dialog.title && <p className="text-base font-bold text-gray-900 mb-1">{dialog.title}</p>}
                        <p
                            id={`feedback-dialog-${dialog.id}`}
                            className="text-sm text-gray-700 whitespace-pre-line break-words max-h-[60vh] overflow-y-auto"
                        >
                            {dialog.message}
                        </p>
                    </div>
                </div>
                <div className="mt-5 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
                    {!dialog.acknowledgeOnly && (
                        <button
                            ref={cancelRef}
                            type="button"
                            onClick={() => feedbackStore.settleDialog(dialog.id, false)}
                            className="px-4 py-2.5 rounded-xl border border-gray-200 text-sm font-semibold text-gray-700 hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-300"
                        >
                            {dialog.cancelLabel}
                        </button>
                    )}
                    <button
                        ref={confirmRef}
                        type="button"
                        onClick={() => feedbackStore.settleDialog(dialog.id, true)}
                        className={`px-4 py-2.5 rounded-xl text-sm font-semibold text-white focus:outline-none focus-visible:ring-2 ${confirmClass}`}
                    >
                        {dialog.confirmLabel}
                    </button>
                </div>
            </div>
        </div>
    );
};

/** Dibuja los avisos y confirmaciones de utils/feedback. Se monta una vez en la raiz. */
export const FeedbackHost = () => {
    const { toasts, dialogs } = useSyncExternalStore(feedbackStore.subscribe, feedbackStore.getSnapshot);

    useLayoutEffect(() => feedbackStore.registerHost(), []);

    // Los dialogos se atienden de a uno, en orden.
    const activeDialog = dialogs[0];

    return (
        <>
            {toasts.length > 0 && (
                <div className="pointer-events-none fixed z-[10020] top-4 left-1/2 -translate-x-1/2 sm:left-auto sm:right-4 sm:translate-x-0 w-[calc(100%-2rem)] max-w-sm flex flex-col gap-2">
                    {toasts.map((toast) => (
                        <Toast key={toast.id} toast={toast} />
                    ))}
                </div>
            )}
            {activeDialog && <Dialog key={activeDialog.id} dialog={activeDialog} />}
        </>
    );
};

export default FeedbackHost;
