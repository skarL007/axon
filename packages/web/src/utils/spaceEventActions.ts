import type { NavigateFunction } from 'react-router-dom';
import type { Channel } from '@backspace/shared';
import { SPACE_EVENT_REMINDER_LEAD_MS, spaceEventEffectiveEnd } from '@backspace/shared/src/constants';
import { useUIStore } from '../stores/uiStore';
import { useVoiceStore } from '../stores/voiceStore';
import { hasPermissionBit, PermissionBits } from './permissions';
import { joinVoiceChannel } from './voice';

/**
 * The voice channels of the open space the viewer may schedule a session on:
 * visible, with MANAGE_EVENTS there. Read at channel scope because that is
 * the scope `POST /api/spaces/:id/events` checks (permissions.md, "Client
 * gating"); `channelPermissions` holds the `myPermissions` the space's own
 * instance computed for the viewer's id there.
 */
export function schedulableVoiceChannels(channels: readonly Channel[], channelPermissions: ReadonlyMap<string, string>): Channel[] {
  return channels.filter((channel) => {
    if (channel.type !== 'voice') return false;
    const perms = channelPermissions.get(channel.id);
    return hasPermissionBit(perms, PermissionBits.VIEW_CHANNEL) && hasPermissionBit(perms, PermissionBits.MANAGE_EVENTS);
  });
}

/** Where a session stands at `now`, for the badge and the Agenda card. */
export type SessionPhase = 'live' | 'soon' | 'later' | 'over';

export function sessionPhase(event: { startsAt: number; endsAt: number | null; cancelledAt: number | null }, now: number): SessionPhase {
  if (event.cancelledAt !== null || spaceEventEffectiveEnd(event) <= now) return 'over';
  if (event.startsAt <= now) return 'live';
  if (event.startsAt - now <= SPACE_EVENT_REMINDER_LEAD_MS) return 'soon';
  return 'later';
}

/**
 * One click into a session's voice channel: join it (unless already in it)
 * and show it. On the phone the voice screen is pushed, as the mobile channel
 * list does after its join sheet. Must run inside the click handler: joining
 * arms the microphone, which browsers only allow from a user gesture.
 */
export function joinSessionChannel(spaceId: string, channelId: string, navigate: NavigateFunction): void {
  const voice = useVoiceStore.getState();
  const alreadyIn = voice.currentVoiceChannelId === channelId && voice.voiceConnectionStatus !== 'disconnected';
  if (!alreadyIn) joinVoiceChannel(channelId, voice.connectFn ?? undefined);
  const ui = useUIStore.getState();
  if (ui.activeModal === 'spaceEvents') ui.closeModal();
  if (ui.isMobile) {
    ui.pushMobileScreen('voice-full');
    return;
  }
  navigate(`/channels/${encodeURIComponent(spaceId)}/${encodeURIComponent(channelId)}`);
}

/**
 * `<input type="datetime-local">` speaks local wall-clock time as
 * `YYYY-MM-DDTHH:mm`; these convert to and from epoch ms. Not display text,
 * so they do not go through the formatters.
 */
export function toDateTimeLocalValue(timestamp: number): string {
  const d = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromDateTimeLocalValue(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const [, y, mo, d, h, mi] = match;
  const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), 0, 0);
  const time = date.getTime();
  return Number.isFinite(time) ? time : null;
}
