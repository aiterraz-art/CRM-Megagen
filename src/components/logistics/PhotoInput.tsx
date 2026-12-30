import { useEffect, useId, useMemo, useState } from 'react';
import { Camera, Image as ImageIcon, X } from 'lucide-react';
import { preparePhoto } from '../../utils/imageCompress';

type PhotoInputProps = {
    photos: File[];
    onChange: (photos: File[]) => void;
    max?: number;
    disabled?: boolean;
    /** Se llama al abrir la camara: Android puede recargar la app mientras esta abierta. */
    onBeforeOpen?: () => void;
};

/** Toma o elige fotos y las deja comprimidas, listas para subir. */
const PhotoInput = ({ photos, onChange, max = 1, disabled = false, onBeforeOpen }: PhotoInputProps) => {
    const id = useId();
    const [preparing, setPreparing] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const previews = useMemo(
        () => photos.map((photo) => (/hei[cf]/i.test(photo.type) ? null : URL.createObjectURL(photo))),
        [photos]
    );
    useEffect(() => () => previews.forEach((url) => url && URL.revokeObjectURL(url)), [previews]);

    const handleFiles = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(event.target.files || []);
        event.target.value = '';
        if (files.length === 0) return;

        setPreparing(true);
        setError(null);
        try {
            const prepared: File[] = [];
            // De a una: varias fotos de 12 MP a la vez agotan la memoria del telefono.
            for (const file of files.slice(0, max === 1 ? 1 : max - photos.length)) prepared.push(await preparePhoto(file));
            onChange(max === 1 ? prepared : [...photos, ...prepared]);
            if (max > 1 && files.length > max - photos.length) setError(`Puedes adjuntar hasta ${max} fotos.`);
        } catch (photoError: any) {
            setError(photoError?.message || 'No se pudo leer la foto. Intenta de nuevo.');
        } finally {
            setPreparing(false);
        }
    };

    const canAdd = !disabled && !preparing && (max === 1 || photos.length < max);
    const buttonClass = `inline-flex items-center justify-center gap-2 rounded-2xl border px-4 py-4 text-sm font-bold focus-within:ring-2 focus-within:ring-indigo-400 ${canAdd ? 'cursor-pointer' : 'pointer-events-none opacity-50'}`;

    return (
        <div className="space-y-3">
            {photos.length > 0 && (
                <div className={max === 1 ? '' : 'grid grid-cols-3 gap-2'}>
                    {photos.map((photo, index) => (
                        <div key={index} className="relative overflow-hidden rounded-2xl border border-gray-200 bg-gray-50">
                            {previews[index] ? (
                                <img src={previews[index]!} alt={`Foto ${index + 1}`} className={max === 1 ? 'h-64 w-full object-contain' : 'aspect-square w-full object-cover'} />
                            ) : (
                                <div className="flex aspect-square w-full items-center justify-center text-xs font-bold text-gray-400">Foto lista</div>
                            )}
                            <button
                                type="button"
                                disabled={disabled}
                                onClick={() => onChange(photos.filter((_, position) => position !== index))}
                                aria-label={`Quitar foto ${index + 1}`}
                                className="absolute right-1 top-1 flex h-9 w-9 items-center justify-center rounded-full bg-slate-900/70 text-white"
                            >
                                <X size={16} />
                            </button>
                        </div>
                    ))}
                </div>
            )}

            <div className="grid grid-cols-2 gap-3">
                <label htmlFor={`${id}-camera`} className={`${buttonClass} border-indigo-200 bg-indigo-50 text-indigo-700`} onClick={onBeforeOpen}>
                    <Camera size={18} /> {photos.length > 0 && max === 1 ? 'Tomar otra' : 'Tomar foto'}
                    <input id={`${id}-camera`} type="file" accept="image/*" capture="environment" disabled={!canAdd} onChange={handleFiles} className="sr-only" />
                </label>
                <label htmlFor={`${id}-gallery`} className={`${buttonClass} border-gray-200 bg-white text-gray-700`} onClick={onBeforeOpen}>
                    <ImageIcon size={18} /> Galería
                    <input id={`${id}-gallery`} type="file" accept="image/*,.heic,.heif" multiple={max > 1} disabled={!canAdd} onChange={handleFiles} className="sr-only" />
                </label>
            </div>
            {preparing && <p className="text-xs font-bold text-amber-600">Procesando foto...</p>}
            {error && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}
        </div>
    );
};

export default PhotoInput;
