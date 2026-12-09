import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * El modulo guarda estado propio (avisos, dialogos y si hay un host montado), asi que
 * cada test lo importa de nuevo para partir limpio.
 */
const loadFeedback = async () => {
    vi.resetModules();
    return import('./feedback');
};

describe('feedback', () => {
    beforeEach(() => {
        vi.stubGlobal('window', { alert: vi.fn(), confirm: vi.fn(() => true) });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('sin host montado usa los dialogos nativos para no perder el mensaje', async () => {
        const { notify, confirmAction } = await loadFeedback();
        notify.error('Algo fallo');
        expect(window.alert).toHaveBeenCalledWith('Algo fallo');
        await expect(confirmAction('¿Seguro?')).resolves.toBe(true);
        expect(window.confirm).toHaveBeenCalledWith('¿Seguro?');
    });

    it('con host montado encola avisos sin abrir dialogos nativos', async () => {
        const { notify, feedbackStore } = await loadFeedback();
        feedbackStore.registerHost();
        notify.success('Guardado');
        expect(window.alert).not.toHaveBeenCalled();
        expect(feedbackStore.getSnapshot().toasts).toMatchObject([{ tone: 'success', message: 'Guardado' }]);
    });

    it('acepta errores y descarta mensajes vacios', async () => {
        const { notify, feedbackStore } = await loadFeedback();
        feedbackStore.registerHost();
        notify.error(new Error('Sin conexión'));
        notify.info('   ');
        notify.info(null);
        expect(feedbackStore.getSnapshot().toasts.map((toast) => toast.message)).toEqual(['Sin conexión']);
    });

    it('un mismo aviso repetido no se apila y se muestran como maximo cuatro', async () => {
        const { notify, feedbackStore } = await loadFeedback();
        feedbackStore.registerHost();
        notify.warning('Selecciona un cliente');
        notify.warning('Selecciona un cliente');
        expect(feedbackStore.getSnapshot().toasts).toHaveLength(1);

        ['1', '2', '3', '4', '5'].forEach((n) => notify.info(`Aviso ${n}`));
        expect(feedbackStore.getSnapshot().toasts.map((toast) => toast.message)).toEqual(['Aviso 2', 'Aviso 3', 'Aviso 4', 'Aviso 5']);
    });

    it('los errores y mensajes largos duran mas en pantalla', async () => {
        const { notify, feedbackStore } = await loadFeedback();
        feedbackStore.registerHost();
        notify.success('Ok');
        notify.error('Falló');
        notify.success('x'.repeat(300));
        const [ok, error, long] = feedbackStore.getSnapshot().toasts;
        expect(error.durationMs).toBeGreaterThan(ok.durationMs);
        expect(long.durationMs).toBeGreaterThan(ok.durationMs);
        expect(long.durationMs).toBeLessThanOrEqual(20000);
    });

    it('confirmAction se resuelve con la respuesta del usuario', async () => {
        const { confirmAction, feedbackStore } = await loadFeedback();
        feedbackStore.registerHost();

        const accepted = confirmAction('¿Enviar la cotización?');
        const [dialog] = feedbackStore.getSnapshot().dialogs;
        expect(dialog).toMatchObject({ message: '¿Enviar la cotización?', destructive: false, acknowledgeOnly: false });
        feedbackStore.settleDialog(dialog.id, true);
        await expect(accepted).resolves.toBe(true);

        const declined = confirmAction('¿Enviar otra vez?');
        feedbackStore.settleDialog(feedbackStore.getSnapshot().dialogs[0].id, false);
        await expect(declined).resolves.toBe(false);
        expect(feedbackStore.getSnapshot().dialogs).toEqual([]);
    });

    it('marca como destructivas las acciones que eliminan o cancelan', async () => {
        const { confirmAction, feedbackStore } = await loadFeedback();
        feedbackStore.registerHost();
        void confirmAction('¿Eliminar el producto?');
        void confirmAction('¿Cancelar el pedido #120?');
        void confirmAction({ message: '¿Continuar?', destructive: true });
        expect(feedbackStore.getSnapshot().dialogs.map((dialog) => dialog.destructive)).toEqual([true, true, true]);
    });

    it('showMessage espera a que el usuario cierre el aviso', async () => {
        const { showMessage, feedbackStore } = await loadFeedback();
        feedbackStore.registerHost();
        let closed = false;
        const pending = showMessage('Importación finalizada').then(() => { closed = true; });

        await Promise.resolve();
        expect(closed).toBe(false);
        const [dialog] = feedbackStore.getSnapshot().dialogs;
        expect(dialog).toMatchObject({ acknowledgeOnly: true, confirmLabel: 'Entendido' });

        feedbackStore.settleDialog(dialog.id, true);
        await pending;
        expect(closed).toBe(true);
    });

    it('al desmontar el host vuelve a los dialogos nativos', async () => {
        const { notify, feedbackStore } = await loadFeedback();
        const unregister = feedbackStore.registerHost();
        unregister();
        notify.info('Hola');
        expect(window.alert).toHaveBeenCalledWith('Hola');
    });
});
