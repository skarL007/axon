/**
 * The toasts raised outside components (stores, hooks, utils) read their copy
 * from the catalogs at the moment they fire, so a Brazilian-Portuguese user
 * sees Portuguese. These tests switch the language and check representative
 * toasts from each converted module.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';

vi.mock('../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: () => ({
      clearInputDenial: vi.fn(),
      resumeContext: vi.fn(async () => {}),
      setInputDevice: vi.fn(async () => {
        const err = new Error('denied');
        err.name = 'NotFoundError';
        throw err;
      }),
    }),
  },
}));
vi.mock('../hooks/useWebSocket', () => ({ wsSend: vi.fn() }));

import i18n from './index';
import { buildCallUndeliverableToast } from '../utils/callUndeliverableToast';
import { copyImageToClipboard } from '../utils/imageActions';
import { requestMicPermission } from '../utils/voice';
import { useFederationToasts } from '../hooks/useFederationToasts';
import { useInstanceStore, type ConnectedInstance } from '../stores/instanceStore';
import { useUIStore } from '../stores/uiStore';

function lastToast(): string | undefined {
  const toasts = useUIStore.getState().toasts;
  return toasts[toasts.length - 1]?.message;
}

let previous: string;

beforeEach(async () => {
  previous = i18n.language;
  await i18n.changeLanguage('pt-BR');
  useUIStore.setState({ toasts: [] });
});

afterEach(async () => {
  await i18n.changeLanguage(previous);
});

describe('toast copy in Brazilian Portuguese', () => {
  it('describes undeliverable calls', () => {
    const fail = { reason: 'peer_transient_failure', peerLabel: 'nova' };
    expect(buildCallUndeliverableToast([fail], true, 'start')).toBe('Não foi possível alcançar nova. Tente de novo daqui a pouco.');
    expect(buildCallUndeliverableToast([fail, { reason: 'no_recipient', peerLabel: 'orbit' }], true, 'start'))
      .toBe('Não foi possível alcançar 2 instâncias: nova, orbit.');
    expect(buildCallUndeliverableToast([], true, 'accept')).toBe('Não deu para confirmar com a instância anfitriã que você atendeu — a chamada caiu.');
  });

  it('confirms a copied image link', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await copyImageToClipboard('https://media.tenor.com/abc/tenor.gif');
    expect(lastToast()).toBe('Link do GIF copiado');
  });

  it('explains a missing microphone on retry', async () => {
    await expect(requestMicPermission()).resolves.toBe(false);
    expect(lastToast()).toBe('Nenhum microfone encontrado.');
  });

  it('reports a lost and a restored federation connection', () => {
    const instance = (status: ConnectedInstance['status']) => ({ origin: 'https://orbit.example', label: 'Orbit', status }) as ConnectedInstance;
    useInstanceStore.setState({ instances: [instance('connected')] });
    renderHook(() => useFederationToasts());
    act(() => { useInstanceStore.setState({ instances: [instance('disconnected')] }); });
    expect(lastToast()).toBe('Conexão com Orbit perdida — reconectando…');
    act(() => { useInstanceStore.setState({ instances: [instance('connected')] }); });
    expect(lastToast()).toBe('Conectado de novo a Orbit');
  });

  it('pluralises pending peering requests', () => {
    expect(i18n.t('federation:toasts.pendingPeering', { count: 1 })).toBe('Você tem 1 solicitação de pareamento pendente');
    expect(i18n.t('federation:toasts.pendingPeering', { count: 3 })).toBe('Você tem 3 solicitações de pareamento pendentes');
  });
});
