import { useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { fetchLatestBuildId, isNewerBuild, reloadToBuild } from '../utils/appVersion';

const PERIODIC_CHECK_MS = 15 * 60 * 1000;
const FOCUS_CHECK_MIN_GAP_MS = 5 * 60 * 1000;

/**
 * Avisa cuando hay una version nueva publicada.
 *
 * La recarga automatica esta desactivada (MANUAL_REFRESH_ONLY) para no interrumpir a
 * nadie a mitad de un formulario. Sin aviso, una pestana abierta seguia con el codigo
 * viejo durante horas o dias, sin las correcciones. Este aviso no recarga nada: el usuario
 * decide cuando actualizar.
 *
 * Se revisa al abrir, al volver a la pestana (como maximo cada 5 min) y cada 15 min.
 */
const AppUpdateBanner = () => {
    const [availableBuild, setAvailableBuild] = useState<string | null>(null);
    const [dismissedBuild, setDismissedBuild] = useState<string | null>(null);
    const [reloading, setReloading] = useState(false);
    const lastCheckRef = useRef(0);

    useEffect(() => {
        let cancelled = false;

        const check = async () => {
            lastCheckRef.current = Date.now();
            const latest = await fetchLatestBuildId();
            if (!cancelled && isNewerBuild(latest)) setAvailableBuild(latest);
        };

        const onVisible = () => {
            if (document.visibilityState !== 'visible') return;
            if (Date.now() - lastCheckRef.current < FOCUS_CHECK_MIN_GAP_MS) return;
            void check();
        };

        void check();
        const intervalId = window.setInterval(() => void check(), PERIODIC_CHECK_MS);
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            cancelled = true;
            window.clearInterval(intervalId);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, []);

    if (!availableBuild || availableBuild === dismissedBuild) return null;

    return (
        <div
            role="status"
            className="fixed z-[10005] bottom-4 left-1/2 -translate-x-1/2 w-[calc(100%-2rem)] max-w-md rounded-2xl border border-indigo-200 bg-white shadow-xl p-3 flex items-center gap-3"
        >
            <div className="w-9 h-9 rounded-xl bg-indigo-100 text-indigo-600 flex items-center justify-center shrink-0">
                <RefreshCw size={18} className={reloading ? 'animate-spin' : ''} />
            </div>
            <div className="flex-1 min-w-0">
                <p className="text-sm font-bold text-gray-900">Hay una versión nueva del CRM</p>
                <p className="text-xs text-gray-500">Guarda lo que estés haciendo y actualiza cuando puedas.</p>
            </div>
            <button
                type="button"
                disabled={reloading}
                onClick={() => {
                    setReloading(true);
                    void reloadToBuild(availableBuild);
                }}
                className="px-3 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 disabled:opacity-60 shrink-0"
            >
                Actualizar
            </button>
            <button
                type="button"
                onClick={() => setDismissedBuild(availableBuild)}
                className="p-1 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 shrink-0"
                aria-label="Recordar más tarde"
            >
                <X size={16} />
            </button>
        </div>
    );
};

export default AppUpdateBanner;
