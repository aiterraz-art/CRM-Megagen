import { ReactNode, useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

type ModalProps = {
    title: string;
    subtitle?: ReactNode;
    onClose: () => void;
    children: ReactNode;
    footer?: ReactNode;
    wide?: boolean;
};

/** Ventana de logistica: pantalla completa en el telefono, centrada en escritorio. */
const Modal = ({ title, subtitle, onClose, children, footer, wide = false }: ModalProps) => {
    const titleId = useId();
    const panelRef = useRef<HTMLDivElement>(null);
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    useEffect(() => {
        const previousFocus = document.activeElement as HTMLElement | null;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        panelRef.current?.focus();
        const onKeyDown = (event: KeyboardEvent) => {
            // Con un aviso de confirmacion encima, Escape le pertenece a ese aviso.
            if (event.key !== 'Escape' || document.querySelector('[role="alertdialog"]')) return;
            const dialogs = document.querySelectorAll('[role="dialog"]');
            if (dialogs[dialogs.length - 1] === panelRef.current) onCloseRef.current();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => {
            window.removeEventListener('keydown', onKeyDown);
            document.body.style.overflow = previousOverflow;
            previousFocus?.focus?.();
        };
    }, []);

    return createPortal(
        <div className="fixed inset-0 z-[200] flex items-end justify-center bg-slate-900/50 sm:items-center sm:p-4">
            <div
                ref={panelRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                tabIndex={-1}
                className={`flex h-[100dvh] w-full flex-col bg-white outline-none sm:h-auto sm:max-h-[92dvh] sm:rounded-[2rem] sm:shadow-2xl ${wide ? 'sm:max-w-6xl' : 'sm:max-w-2xl'}`}
            >
                <header className="flex items-start justify-between gap-3 border-b border-gray-100 px-5 py-4 pt-[max(1rem,env(safe-area-inset-top))]">
                    <div className="min-w-0">
                        <h2 id={titleId} className="break-words text-lg font-black text-gray-900 sm:text-xl">{title}</h2>
                        {subtitle && <div className="mt-1 text-sm font-medium text-gray-500">{subtitle}</div>}
                    </div>
                    <button type="button" onClick={onClose} aria-label="Cerrar" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-gray-50 text-gray-600 hover:bg-gray-100"><X size={20} /></button>
                </header>
                <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">{children}</div>
                {footer && <footer className="flex flex-wrap justify-end gap-2 border-t border-gray-100 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))]">{footer}</footer>}
            </div>
        </div>,
        document.body
    );
};

export default Modal;
