/**
 * Carga diferida de librerias pesadas.
 *
 * Excel (xlsx, ~140 KB comprimido) y PDF (jspdf + html2canvas, ~170 KB) solo se usan al
 * exportar, importar o generar un documento. Importarlas de forma estatica hacia que cada
 * pantalla que las usa las descargara al abrirse, aunque el usuario nunca pulsara el boton.
 * Asi se descargan la primera vez que se necesitan y quedan en cache del navegador.
 */
export const loadXlsx = () => import('xlsx');

export const loadJsPdf = async () => (await import('jspdf')).default;

export const loadPdfCaptureLibs = async () => {
    const [{ default: jsPDF }, { default: html2canvas }] = await Promise.all([
        import('jspdf'),
        import('html2canvas'),
    ]);
    return { jsPDF, html2canvas };
};
