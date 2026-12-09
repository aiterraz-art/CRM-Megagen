import { CheckCircle2, X as XIcon } from 'lucide-react';
import { APIProvider, Map, AdvancedMarker, Pin } from '@vis.gl/react-google-maps';

type LatLng = { lat: number; lng: number };

type LocationPickerModalProps = {
    location: LatLng | null;
    onPick: (location: LatLng) => void;
    onClose: () => void;
};

/** Permite fijar a mano la ubicacion de la cotizacion (simulacion GPS para roles autorizados). */
const LocationPickerModal = ({ location, onPick, onClose }: LocationPickerModalProps) => (
        <div className="fixed inset-0 z-[2100] bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
            <div className="bg-white w-full max-w-4xl h-[75dvh] sm:h-[600px] rounded-3xl shadow-2xl overflow-hidden relative flex flex-col">
                <div className="absolute top-4 left-4 right-16 sm:right-auto z-10 bg-white/90 backdrop-blur px-4 py-2 rounded-xl shadow-lg border border-gray-100">
                    <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Simulación GPS</p>
                    <p className="font-bold text-indigo-600">Haz click en el mapa para fijar ubicación</p>
                </div>
                <button
                    onClick={onClose}
                    className="absolute top-4 right-4 z-10 bg-white text-gray-400 p-2 rounded-full hover:bg-gray-100 shadow-lg transition-all"
                >
                    <XIcon size={24} />
                </button>

                <div className="flex-1 w-full h-full relative">
                    <APIProvider apiKey={import.meta.env.VITE_GOOGLE_MAPS_API_KEY}>
                        <Map
                            defaultCenter={{ lat: -33.4489, lng: -70.6693 }}
                            defaultZoom={12}
                            mapId="PICKER_MAP"
                            className="w-full h-full"
                            disableDefaultUI={false}
                            onClick={(e) => {
                                if (e.detail.latLng) {
                                    onPick({ lat: e.detail.latLng.lat, lng: e.detail.latLng.lng });
                                }
                            }}
                        >
                            {location && (
                                <AdvancedMarker position={location}>
                                    <Pin background={'#22c55e'} borderColor={'#15803d'} glyphColor={'white'} scale={1.3} />
                                </AdvancedMarker>
                            )}
                        </Map>
                    </APIProvider>

                    {location && (
                        <div className="absolute bottom-8 left-1/2 -translate-x-1/2 z-20">
                            <button
                                onClick={onClose}
                                className="whitespace-nowrap bg-green-500 text-white px-6 sm:px-8 py-3 rounded-full font-bold shadow-xl hover:bg-green-600 transition-all active:scale-95 flex items-center"
                            >
                                <CheckCircle2 size={18} className="mr-2" />
                                Confirmar Ubicación
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </div>
);

export default LocationPickerModal;
