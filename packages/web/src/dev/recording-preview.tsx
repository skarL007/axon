// Dev-only workbench for the screen recorder. Nothing in the app imports this
// file; `dev-recording.html` is its only entry. It renders the real voice
// control bar (with the record button and popover), the recording indicator
// and the toasts over a seeded DM call, so the recorder can be driven in a
// browser without a server or a LiveKit room. `?lang=` and `?theme=` pick the
// language and theme. A browser test can replace getDisplayMedia with a fake
// capture before the page loads (see docs/systems/voice.md, "Screen recording").
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import i18n, { initI18n } from '../i18n';
import { initializeInterfaceScale } from '../platform/interfaceScale';
import { useVoiceStore } from '../stores/voiceStore';
import { VoiceControlBar } from '../components/voice/VoiceControlBar';
import { RecordingIndicator } from '../components/voice/RecordingIndicator';
import { ToastContainer } from '../components/ui/ToastContainer';
import '../styles/globals.css';

async function main(): Promise<void> {
  const host = document.getElementById('root');
  if (!host) throw new Error('missing #root');
  const params = new URLSearchParams(window.location.search);
  initializeInterfaceScale();
  await initI18n();
  document.documentElement.dataset.theme = params.get('theme') ?? 'aether-drift';
  await i18n.changeLanguage(params.get('lang') ?? 'en');
  useVoiceStore.setState({
    currentVoiceChannelId: null,
    activeDmCall: { dmChannelId: 'dm-preview' } as never,
    isScreenSharing: params.has('sharing'),
  });
  createRoot(host).render(
    <MemoryRouter>
      <div className="h-[calc(100*var(--app-vh))] relative group/voice bg-surface-chat">
        <VoiceControlBar revealed idleChrome />
        <RecordingIndicator />
        <ToastContainer />
      </div>
    </MemoryRouter>,
  );
}

void main();
