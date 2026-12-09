import { X as XIcon } from 'lucide-react';
import { APIProvider, Map, AdvancedMarker, Pin } from '@vis.gl/react-google-maps';

type QuotationLocationModalProps = {
    quotation: { folio?: number | string | null; location: { lat: number | string; lng: number | string } };
    onClose: () => void;
};

/** Mapa con el punto donde se creo la cotizacion. */
const QuotationLocationModal = ({ quotation, onClose }: QuotationLocationModalProps) => (
        <div className="fixed inset-0 z-[2000] bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
            <div className="bg-white w-full max-w-4xl h-[75dvh] sm:h-[600px] rounded-3xl shadow-2xl overflow-hidden animate-in fade-in zoom-in duration-300 relative flex flex-col">
                <div className="absolute top-4 left-4 z-10 bg-white/90 backdrop-blur px-4 py-2 rounded-xl shadow-lg border border-gray-100">
                    <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Ubicación de Creación</p>
                    <p className="font-bold text-indigo-600">Folio: {quotation.folio}</p>
                </div>
                <button
                    onClick={onClose}
                    className="absolute top-4 right-4 z-10 bg-white text-gray-400 p-2 rounded-full hover:bg-gray-100 shadow-lg transition-all"
                >
                    <XIcon size={24} />
                </button>

                <div className="flex-1 w-full h-full">
                    <APIProvider apiKey={import.meta.env.VITE_GOOGLE_MAPS_API_KEY}>
                        <Map
                            defaultCenter={{ lat: Number(quotation.location.lat), lng: Number(quotation.location.lng) }}
                            defaultZoom={15}
                            mapId="QUOTATION_MAP"
                            className="w-full h-full"
                            disableDefaultUI={false}
                        >
                            <AdvancedMarker position={{ lat: Number(quotation.location.lat), lng: Number(quotation.location.lng) }}>
                                <Pin background={'#4f46e5'} borderColor={'#312e81'} glyphColor={'white'} scale={1.2} />
                            </AdvancedMarker>
                        </Map>
                    </APIProvider>
                </div>
            </div>
        </div>
);

export default QuotationLocationModal;
