import { useRef, useState } from 'react';
import { Paperclip, Send, X } from 'lucide-react';
import { sendGmailMessage } from '../../utils/gmail';
import { notify } from '../../utils/feedback';
import type { Client } from './clientHelpers';

type ClientEmailModalProps = {
    client: Client;
    senderName: string | null | undefined;
    profileId: string | null | undefined;
    onClose: () => void;
};

/** Redacta y envia un correo al cliente desde la cuenta de Google del usuario. */
const ClientEmailModal = ({ client, senderName, profileId, onClose }: ClientEmailModalProps) => {
    const [emailData, setEmailData] = useState(() => ({
        to: client.email || '',
        cc: '',
        subject: `Cotización Dental - ${client.name}`,
        message: `Estimados ${client.name},\n\nAdjunto lo solicitado.\n\nSaludos cordiales,\n${senderName || 'Dr. Alfredo Terraza'}`,
    }));
    const [attachment, setAttachment] = useState<File | null>(null);
    const [sendingEmail, setSendingEmail] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files && e.target.files[0]) {
            const file = e.target.files[0];
            if (file.size > 20 * 1024 * 1024) { // 20MB limit
                notify.warning('⚠️ El archivo es muy pesado. Máximo 20MB.');
                return;
            }
            setAttachment(file);
        }
    };

    const handleSendGmail = async (e: React.FormEvent) => {
        e.preventDefault();
        setSendingEmail(true);
        try {
            await sendGmailMessage({
                to: emailData.to,
                cc: emailData.cc,
                subject: emailData.subject,
                message: emailData.message,
                attachment,
                clientId: client.id,
                profileId: profileId ?? undefined,
            });

            notify.success('¡Correo enviado exitosamente!');
            onClose();
        } catch (error: any) {
            console.error('Error sending email:', error);
            notify.error(`Error: ${error.message} `);
        } finally {
            setSendingEmail(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-black/60 backdrop-blur-sm">
            <div className="bg-white w-full sm:max-w-2xl rounded-t-[2rem] sm:rounded-[2.5rem] shadow-2xl overflow-hidden animate-in zoom-in duration-300 max-h-[92dvh] overflow-y-auto overscroll-contain">
                <div className="p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:p-8 md:p-10">
                    <div className="flex justify-between items-center gap-3 mb-6 sm:mb-8">
                        <div className="min-w-0">
                            <h3 className="text-xl sm:text-2xl font-black text-gray-900">Redactar Correo</h3>
                            <p className="text-gray-400 font-bold text-sm">Enviando como {senderName}</p>
                        </div>
                        <button onClick={onClose} className="p-2 bg-gray-50 rounded-full hover:bg-gray-100 transition-colors">
                            <X size={20} className="text-gray-400" />
                        </button>
                    </div>

                    <form onSubmit={handleSendGmail} className="space-y-5">
                        <div className="space-y-1">
                            <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">Para</label>
                            <input
                                type="email"
                                disabled
                                className="w-full p-4 bg-gray-100 text-gray-500 rounded-2xl font-medium outline-none cursor-not-allowed truncate"
                                value={emailData.to}
                            />
                        </div>

                        <div className="space-y-1">
                            <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">CC / BCC (Opcional)</label>
                            <input
                                type="text"
                                placeholder="correo@ejemplo.com, jefe@dental.cl"
                                className="w-full p-4 bg-gray-50 focus:bg-white focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none"
                                value={emailData.cc}
                                onChange={e => setEmailData({ ...emailData, cc: e.target.value })}
                            />
                        </div>

                        <div className="space-y-1">
                            <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">Asunto</label>
                            <input
                                required
                                type="text"
                                className="w-full p-4 bg-gray-50 focus:bg-white focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-bold text-gray-900 outline-none"
                                value={emailData.subject}
                                onChange={e => setEmailData({ ...emailData, subject: e.target.value })}
                            />
                        </div>

                        <div className="space-y-1">
                            <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">Mensaje</label>
                            <textarea
                                required
                                rows={8}
                                className="w-full p-4 bg-gray-50 focus:bg-white focus:ring-4 focus:ring-indigo-500/10 rounded-2xl transition-all font-medium text-gray-700 outline-none resize-none"
                                value={emailData.message}
                                onChange={e => setEmailData({ ...emailData, message: e.target.value })}
                            />
                        </div>

                        <div className="flex flex-col sm:flex-row sm:items-center justify-between pt-4 gap-3 sm:gap-4">
                            <input
                                type="file"
                                ref={fileInputRef}
                                className="hidden"
                                accept=".pdf,.doc,.docx,.jpg,.png"
                                onChange={handleFileChange}
                            />
                            <button
                                type="button"
                                className={`flex items-center justify-center sm:justify-start space-x-2 transition-colors px-4 py-3 sm:py-2 rounded-xl border ${attachment ? 'bg-indigo-50 border-indigo-200 text-indigo-700' : 'border-gray-200 text-gray-500 hover:bg-gray-50'}`}
                                onClick={() => fileInputRef.current?.click()}
                            >
                                <Paperclip size={18} />
                                <span className="text-xs font-bold truncate max-w-[150px]">
                                    {attachment ? attachment.name : 'Adjuntar Archivo'}
                                </span>
                                {attachment && (
                                    <X
                                        size={14}
                                        className="ml-2 cursor-pointer hover:text-red-500"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setAttachment(null);
                                            if (fileInputRef.current) fileInputRef.current.value = '';
                                        }}
                                    />
                                )}
                            </button>

                            <button
                                type="submit"
                                disabled={sendingEmail}
                                className="bg-indigo-600 text-white px-8 py-4 rounded-2xl font-black shadow-xl shadow-indigo-200 hover:bg-indigo-700 active:scale-95 transition-all disabled:opacity-50 flex items-center justify-center w-full sm:w-auto sm:min-w-[160px]"
                            >
                                {sendingEmail ? (
                                    <span className="animate-pulse">Enviando...</span>
                                ) : (
                                    <>
                                        <Send size={18} className="mr-2" />
                                        Enviar Correo
                                    </>
                                )}
                            </button>
                        </div>
                    </form>
                </div>
            </div>
        </div>
    );
};

export default ClientEmailModal;
