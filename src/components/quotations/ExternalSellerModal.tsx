import { X as XIcon } from 'lucide-react';
import { getSellerDisplayName, type SellerOption } from './quotationHelpers';

type ExternalSellerModalProps = {
    externalSellers: SellerOption[];
    selectedKey: string | null;
    name: string;
    email: string;
    saving: boolean;
    onNameChange: (value: string) => void;
    onEmailChange: (value: string) => void;
    onPick: (sellerKey: string) => void;
    onClose: () => void;
    onSave: () => void;
};

/** Alta y seleccion de vendedores externos (sin cuenta en el CRM) para la cotizacion. */
const ExternalSellerModal = ({
    externalSellers,
    selectedKey,
    name,
    email,
    saving,
    onNameChange,
    onEmailChange,
    onPick,
    onClose,
    onSave,
}: ExternalSellerModalProps) => (
        <div className="fixed inset-0 z-[2200] flex items-end sm:items-center justify-center bg-black/50 sm:p-4 backdrop-blur-sm">
            <div className="w-full sm:max-w-2xl rounded-t-[2rem] sm:rounded-[2rem] bg-white shadow-2xl border border-gray-100 overflow-hidden flex flex-col max-h-[92dvh]">
                <div className="flex items-start justify-between gap-4 border-b border-gray-100 px-5 sm:px-6 py-5 shrink-0">
                    <div className="min-w-0">
                        <p className="text-[10px] font-black uppercase tracking-[0.24em] text-indigo-500">Catálogo comercial</p>
                        <h3 className="mt-1 text-xl sm:text-2xl font-black text-gray-900">Agregar vendedor externo</h3>
                        <p className="mt-2 text-sm font-medium text-gray-500">
                            Úsalo para vendedores que deben aparecer en la cotización, pero no necesitan acceso al CRM.
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="rounded-full p-2 text-gray-400 transition hover:bg-gray-100 hover:text-gray-600"
                        disabled={saving}
                    >
                        <XIcon size={18} />
                    </button>
                </div>

                <div className="px-5 sm:px-6 py-5 space-y-5 overflow-y-auto overscroll-contain">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="mb-2 block text-[11px] font-black uppercase tracking-widest text-gray-400">
                                Nombre
                            </label>
                            <input
                                type="text"
                                value={name}
                                onChange={(e) => onNameChange(e.target.value)}
                                placeholder="Ej. Daniela Carvajal"
                                className="w-full rounded-2xl border border-gray-200 bg-gray-50 px-4 py-3 text-base sm:text-sm font-medium text-gray-700 outline-none transition focus:border-indigo-300 focus:bg-white"
                            />
                        </div>
                        <div>
                            <label className="mb-2 block text-[11px] font-black uppercase tracking-widest text-gray-400">
                                Correo opcional
                            </label>
                            <input
                                type="email"
                                value={email}
                                onChange={(e) => onEmailChange(e.target.value)}
                                placeholder="Ej. dcarvajal@externo.cl"
                                className="w-full rounded-2xl border border-gray-200 bg-gray-50 px-4 py-3 text-base sm:text-sm font-medium text-gray-700 outline-none transition focus:border-indigo-300 focus:bg-white"
                            />
                        </div>
                    </div>

                    <div className="rounded-2xl border border-indigo-100 bg-indigo-50 px-4 py-4">
                        <p className="text-[10px] font-black uppercase tracking-widest text-indigo-500">Vendedores externos disponibles</p>
                        <div className="mt-3 flex flex-wrap gap-2">
                            {externalSellers.length === 0 && (
                                <span className="text-sm font-medium text-indigo-700">Todavía no hay vendedores externos creados.</span>
                            )}
                            {externalSellers.map((seller) => (
                                <button
                                    key={seller.key}
                                    type="button"
                                    onClick={() => onPick(seller.key)}
                                    className={`rounded-full border px-3 py-2 text-xs font-black uppercase tracking-wide transition ${selectedKey === seller.key
                                        ? 'border-indigo-500 bg-indigo-600 text-white'
                                        : 'border-indigo-200 bg-white text-indigo-700 hover:bg-indigo-100'
                                        }`}
                                >
                                    {getSellerDisplayName(seller)}
                                </button>
                            ))}
                        </div>
                    </div>
                </div>

                <div className="flex flex-col-reverse gap-3 border-t border-gray-100 bg-gray-50/80 px-5 sm:px-6 py-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:pb-4 sm:flex-row sm:justify-end shrink-0">
                    <button
                        type="button"
                        onClick={onClose}
                        className="rounded-2xl px-5 py-3 text-sm font-black text-gray-500 transition hover:bg-gray-200/80"
                        disabled={saving}
                    >
                        Cerrar
                    </button>
                    <button
                        type="button"
                        onClick={onSave}
                        className="rounded-2xl bg-indigo-600 px-5 py-3 text-sm font-black text-white shadow-lg shadow-indigo-200 transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
                        disabled={saving}
                    >
                        {saving ? 'Guardando...' : 'Guardar vendedor externo'}
                    </button>
                </div>
            </div>
        </div>
);

export default ExternalSellerModal;
