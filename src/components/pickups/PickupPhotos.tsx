import { useEffect, useState } from 'react';
import { supabase } from '../../services/supabase';
import { PICKUP_PHOTOS_BUCKET } from '../../utils/pickups';

/** Las fotos son privadas: se abren con enlaces que vencen en una hora. */
const PickupPhotos = ({ paths }: { paths: string[] }) => {
    const [urls, setUrls] = useState<(string | null)[] | null>(null);
    const key = paths.join('|');

    useEffect(() => {
        if (!key) return;
        let cancelled = false;
        setUrls(null);
        const list = key.split('|');
        supabase.storage.from(PICKUP_PHOTOS_BUCKET).createSignedUrls(list, 3600).then(({ data }) => {
            if (!cancelled) setUrls(list.map((path) => data?.find((item) => item.path === path)?.signedUrl || null));
        });
        return () => {
            cancelled = true;
        };
    }, [key]);

    if (!key) return null;
    return (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {paths.map((path, index) => {
                const url = urls?.[index];
                return url ? (
                    <a key={path} href={url} target="_blank" rel="noopener noreferrer" className="overflow-hidden rounded-2xl border border-gray-200 bg-gray-50">
                        <img src={url} alt={`Producto retirado, foto ${index + 1}`} loading="lazy" className="aspect-square w-full object-cover" />
                    </a>
                ) : (
                    <div key={path} className="flex aspect-square items-center justify-center rounded-2xl border border-gray-200 bg-gray-50 p-2 text-center text-xs font-bold text-gray-500">
                        {urls ? 'No se pudo abrir la foto' : 'Cargando foto...'}
                    </div>
                );
            })}
        </div>
    );
};

export default PickupPhotos;
