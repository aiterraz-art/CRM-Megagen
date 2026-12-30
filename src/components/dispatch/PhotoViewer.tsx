import { useState } from 'react';
import { Download } from 'lucide-react';
import { notify } from '../../utils/feedback';
import Modal from '../logistics/Modal';
import { secondaryButton } from '../logistics/ui';

const PhotoViewer = ({ url, title, onClose }: { url: string; title: string; onClose: () => void }) => {
    const [failed, setFailed] = useState(false);
    const download = async () => {
        try {
            const response = await fetch(url);
            if (!response.ok) throw new Error();
            const blobUrl = URL.createObjectURL(await response.blob());
            const link = document.createElement('a');
            link.href = blobUrl;
            link.download = `${title.replace(/[^\w-]+/g, '_')}.jpg`;
            link.click();
            URL.revokeObjectURL(blobUrl);
        } catch {
            notify.error('No se pudo descargar la foto.');
        }
    };
    return (
        <Modal title={title} onClose={onClose} footer={<button type="button" onClick={download} disabled={failed} className={secondaryButton}><Download size={16} /> Descargar</button>}>
            {failed
                ? <p className="p-8 text-center font-bold text-gray-600">No se pudo abrir la foto.</p>
                : <img src={url} alt={title} onError={() => setFailed(true)} className="mx-auto max-h-[70dvh] rounded-2xl object-contain" />}
        </Modal>
    );
};

export default PhotoViewer;
