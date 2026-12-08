import { createPortal } from 'react-dom';
import { AlertCircle, Download, Loader2, RefreshCw, X } from 'lucide-react';

type PaymentProofPreviewModalProps = {
    isOpen: boolean;
    orderFolio: number | null;
    clientName: string;
    title?: string;
    fileName?: string | null;
    blobUrl: string | null;
    fileType: string | null;
    loading: boolean;
    error: string | null;
    canDownload: boolean;
    onClose: () => void;
    onRetry: () => void;
    onDownload: () => void;
};

const isPdfFile = (fileType: string | null, fileName?: string | null) => {
    const normalizedType = String(fileType || '').toLowerCase();
    const normalizedName = String(fileName || '').toLowerCase();
    return normalizedType.includes('pdf') || normalizedName.endsWith('.pdf');
};

const isImageFile = (fileType: string | null, fileName?: string | null) => {
    const normalizedType = String(fileType || '').toLowerCase();
    const normalizedName = String(fileName || '').toLowerCase();
    return normalizedType.startsWith('image/')
        || ['.jpg', '.jpeg', '.png', '.webp'].some((ext) => normalizedName.endsWith(ext));
};

const PaymentProofPreviewModal = ({
    isOpen,
    orderFolio,
    clientName,
    title = 'Comprobante de pago',
    fileName,
    blobUrl,
    fileType,
    loading,
    error,
    canDownload,
    onClose,
    onRetry,
    onDownload
}: PaymentProofPreviewModalProps) => {
    if (!isOpen) return null;

    const showPdf = Boolean(blobUrl && isPdfFile(fileType, fileName));
    const showImage = Boolean(blobUrl && isImageFile(fileType, fileName));
    const showUnsupported = Boolean(blobUrl) && !showPdf && !showImage;

    const modalContent = (
        <div className="fixed inset-0 z-[260] bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-3 md:p-6">
            <div className="w-full max-w-5xl max-h-[92dvh] sm:max-h-[92vh] rounded-t-[2rem] sm:rounded-[2rem] bg-white shadow-2xl overflow-hidden flex flex-col">
                <div className="flex items-start justify-between gap-4 px-5 py-4 md:px-6 md:py-5 border-b border-gray-100">
                    <div className="min-w-0">
                        <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">{title}</p>
                        <h3 className="text-xl md:text-2xl font-black text-gray-900 mt-1 break-all">Pedido #{orderFolio ?? '-'}</h3>
                        <p className="text-sm font-medium text-gray-500 mt-1 truncate">{clientName}</p>
                        {fileName && <p className="text-xs font-bold text-gray-400 mt-2 truncate">{fileName}</p>}
                    </div>
                    <button onClick={onClose} className="p-2 rounded-full hover:bg-gray-100 transition-colors shrink-0">
                        <X size={22} />
                    </button>
                </div>

                <div className="flex-1 min-h-0 bg-gray-50 p-4 md:p-6 overflow-auto overscroll-contain">
                    {loading ? (
                        <div className="h-full min-h-[320px] flex flex-col items-center justify-center text-gray-500">
                            <Loader2 size={34} className="animate-spin text-indigo-600 mb-4" />
                            <p className="text-sm font-bold">Descargando comprobante...</p>
                        </div>
                    ) : error ? (
                        <div className="h-full min-h-[320px] flex items-center justify-center">
                            <div className="max-w-md w-full rounded-[1.5rem] border border-red-100 bg-white p-6 text-center shadow-sm">
                                <AlertCircle size={28} className="mx-auto text-red-500 mb-3" />
                                <h4 className="text-base font-black text-gray-900">No se pudo cargar el comprobante</h4>
                                <p className="text-sm text-red-600 font-medium mt-2">{error}</p>
                                <button
                                    onClick={onRetry}
                                    className="mt-5 inline-flex items-center justify-center rounded-xl bg-indigo-600 px-4 py-3 text-sm font-black text-white hover:bg-indigo-700 transition-colors"
                                >
                                    <RefreshCw size={16} className="mr-2" />
                                    Reintentar
                                </button>
                            </div>
                        </div>
                    ) : showPdf && blobUrl ? (
                        <div className="h-full min-h-[55dvh] sm:min-h-[65vh] rounded-[1.5rem] border border-gray-200 bg-white overflow-hidden shadow-sm">
                            <iframe
                                src={blobUrl}
                                title={`Comprobante pedido ${orderFolio ?? ''}`}
                                className="w-full h-[55dvh] sm:h-[65vh] md:h-[72vh]"
                            />
                        </div>
                    ) : showImage && blobUrl ? (
                        <div className="min-h-[320px] rounded-[1.5rem] border border-gray-200 bg-white overflow-auto shadow-sm p-4 flex items-center justify-center">
                            <img
                                src={blobUrl}
                                alt={`Comprobante pedido ${orderFolio ?? ''}`}
                                className="max-h-[60dvh] sm:max-h-[72vh] w-auto max-w-full object-contain rounded-xl"
                            />
                        </div>
                    ) : showUnsupported ? (
                        <div className="h-full min-h-[320px] flex items-center justify-center">
                            <div className="max-w-md w-full rounded-[1.5rem] border border-amber-100 bg-white p-6 text-center shadow-sm">
                                <AlertCircle size={28} className="mx-auto text-amber-500 mb-3" />
                                <h4 className="text-base font-black text-gray-900">No se puede previsualizar este archivo</h4>
                                <p className="text-sm text-gray-600 font-medium mt-2">
                                    El comprobante fue descargado correctamente, pero este tipo de archivo no tiene vista previa dentro del CRM.
                                </p>
                            </div>
                        </div>
                    ) : (
                        <div className="h-full min-h-[320px] flex items-center justify-center">
                            <div className="max-w-md w-full rounded-[1.5rem] border border-gray-200 bg-white p-6 text-center shadow-sm">
                                <AlertCircle size={28} className="mx-auto text-gray-400 mb-3" />
                                <h4 className="text-base font-black text-gray-900">Sin comprobante disponible</h4>
                                <p className="text-sm text-gray-500 font-medium mt-2">Este pedido no tiene un comprobante cargado para mostrar.</p>
                            </div>
                        </div>
                    )}
                </div>

                <div className="flex items-center justify-end gap-3 px-5 pt-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:py-4 md:px-6 border-t border-gray-100 bg-white">
                    <button
                        onClick={onClose}
                        className="flex-1 sm:flex-none rounded-xl border border-gray-200 px-4 py-3 text-sm font-black text-gray-600 hover:bg-gray-50 transition-colors"
                    >
                        Cerrar
                    </button>
                    <button
                        onClick={onDownload}
                        disabled={!canDownload}
                        className="flex-1 sm:flex-none inline-flex items-center justify-center rounded-xl bg-indigo-600 px-4 py-3 text-sm font-black text-white hover:bg-indigo-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        <Download size={16} className="mr-2" />
                        Descargar
                    </button>
                </div>
            </div>
        </div>
    );

    if (typeof document === 'undefined') return modalContent;
    return createPortal(modalContent, document.body);
};

export default PaymentProofPreviewModal;
