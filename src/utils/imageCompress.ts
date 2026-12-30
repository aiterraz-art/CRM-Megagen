import { prepareBrowserImageUpload } from './heic';

export const MAX_PHOTO_SIDE = 1600;
const JPEG_QUALITY = 0.8;

export const fitWithin = (width: number, height: number, maxSide = MAX_PHOTO_SIDE) => {
    const scale = Math.min(1, maxSide / Math.max(width, height, 1));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
};

const loadImage = (file: Blob) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const image = new Image();
        image.onload = () => {
            URL.revokeObjectURL(url);
            resolve(image);
        };
        image.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error('No se pudo leer la imagen.'));
        };
        image.src = url;
    });

/**
 * Convierte HEIC y reduce la foto a 1600 px por lado en JPG.
 *
 * Las fotos de celular pesan entre 2 y 5 MB; asi quedan en unos 300 KB, que suben con mala
 * senal. Si el telefono no puede procesarla se envia la original: es preferible a perderla.
 */
export const preparePhoto = async (file: File): Promise<File> => {
    const prepared = await prepareBrowserImageUpload(file, { fallbackToOriginalOnFailure: true });
    if (!prepared.previewable) return prepared.file;

    try {
        const image = await loadImage(prepared.file);
        const size = fitWithin(image.naturalWidth, image.naturalHeight);
        const canvas = document.createElement('canvas');
        canvas.width = size.width;
        canvas.height = size.height;
        const context = canvas.getContext('2d');
        if (!context) return prepared.file;
        // Un PNG transparente quedaria negro al pasar a JPG.
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, size.width, size.height);
        context.drawImage(image, 0, 0, size.width, size.height);
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
        if (!blob || blob.size >= prepared.file.size) return prepared.file;
        return new File([blob], 'foto.jpg', { type: 'image/jpeg', lastModified: Date.now() });
    } catch {
        return prepared.file;
    }
};
