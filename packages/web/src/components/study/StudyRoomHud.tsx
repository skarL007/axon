import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useStudyStore } from '../../stores/studyStore';
import { useVoiceStore } from '../../stores/voiceStore';
import { useFloatingPosition } from '../../hooks/useFloatingPosition';
import { usePortalContainer } from '../../hooks/usePortalContainer';
import { VOICE_CHROME_ATTR } from '../../hooks/usePointerReveal';
import { useVoiceParticipantMeta } from '../../hooks/useVoiceParticipantMeta';
import type { ParticipantInfo } from '../../hooks/useLiveKit';
import { studyPeerState, useStudyPeersStore } from '../../study/studyChannel';
import { roomRemainingMs, type RoomSession } from '../../study/studyRoom';
import { resetStudyTimer, skipStudyPhase, startStudyTimer, toggleStudyTimer } from '../../study/studyRoomControl';
import {
  STUDY_HUD_POSITIONS,
  STUDY_HUD_STYLES,
  formatClock,
  type StudyHudPosition,
  type StudyHudStyle,
} from '../../study/studyModel';
import { Avatar } from '../ui/Avatar';
import { StudyRing, StudyRoundDots } from './StudyRing';

const CONFIRM_WINDOW_MS = 3_000;
/** Height of the call header that overlays the stage in fullscreen. */
const FULLSCREEN_HEADER_PX = 48;
const EDGE_PX = 12;
const MAX_AVATARS = 4;

/**
 * A destructive click that asks twice: the first click arms it for three
 * seconds (the caller shows "click again"), the second runs `action`.
 */
export function useConfirmClick(action: () => void): { armed: boolean; onClick: () => void } {
  const [armed, setArmed] = useState(false);
  const timeoutRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
  }, []);
  const onClick = useCallback(() => {
    if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
    if (armed) {
      timeoutRef.current = null;
      setArmed(false);
      action();
      return;
    }
    setArmed(true);
    timeoutRef.current = window.setTimeout(() => {
      timeoutRef.current = null;
      setArmed(false);
    }, CONFIRM_WINDOW_MS);
  }, [armed, action]);
  return { armed, onClick };
}

/** Re-renders four times a second while `active`. */
function useTicker(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [active]);
  return active ? Date.now() : now;
}

/** The people in the call who are in focus right now (you included). */
function useFocusing(now: number): ParticipantInfo[] {
  const participants = useVoiceStore((s) => s.participants);
  const peers = useStudyPeersStore((s) => s.peers);
  const away = useStudyPeersStore((s) => s.away);
  const timer = useStudyStore((s) => s.timer);
  const meFocusing = !away && timer.status === 'running' && (timer.mode !== 'pomodoro' || timer.phase === 'focus');
  return participants.filter((p) => (p.isLocal ? meFocusing : studyPeerState(peers.get(p.identity), now) === 'focus'));
}

const ICON_PLAY = 'M8 5.5v13l10.5-6.5z';
const ICON_PAUSE = 'M7 5h3.5v14H7zm6.5 0H17v14h-3.5z';
const ICON_SKIP = 'M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z';
const ICON_STOP = 'M7 7h10v10H7z';
export const ICON_STUDY = 'M12 3L1 9l11 6 9-4.91V17h2V9L12 3zM5 13.18v4L12 21l7-3.82v-4L12 17l-7-3.82z';

function Icon({ d, size = 16, className }: { d: string; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function FocusAvatar({ participant }: { participant: ParticipantInfo }) {
  const { displayName, avatar, user } = useVoiceParticipantMeta(participant);
  return (
    <span className="rounded-full ring-2 ring-surface-base" title={displayName}>
      <Avatar src={avatar} name={displayName} size={20} userId={participant.homeUserId ?? participant.userId} user={user ?? undefined} />
    </span>
  );
}

/** Up to four faces of the people in focus, then "+N". */
function FocusAvatars({ people, label }: { people: ParticipantInfo[]; label: string }) {
  if (people.length === 0) return null;
  const extra = people.length - MAX_AVATARS;
  return (
    <span className="flex items-center -space-x-1.5" role="img" aria-label={label} title={label}>
      {people.slice(0, MAX_AVATARS).map((p) => <FocusAvatar key={p.identity} participant={p} />)}
      {extra > 0 && (
        <span className="ml-0.5 h-5 min-w-[20px] px-1 rounded-full bg-white/10 text-[10px] font-semibold text-txt-secondary flex items-center justify-center ring-2 ring-surface-base">
          +{extra}
        </span>
      )}
    </span>
  );
}

/** Everything a style needs to draw the session at `now`. */
interface RoomView {
  room: RoomSession;
  focus: boolean;
  clock: string;
  progress: number;
  every: number;
  phaseLabel: string;
  stateLabel: string;
  toggleLabel: string;
  focusing: ParticipantInfo[];
  focusingLabel: string;
}

const quietBtn = 'w-8 h-8 rounded-full flex items-center justify-center text-txt-tertiary hover:text-txt-primary hover:bg-white/[0.08] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';

/** Skip and immediate 1-click end; `withToggle` adds play/pause for styles without a ring button. */
function HudActions({ view, withToggle = false }: { view: RoomView; withToggle?: boolean }) {
  const { t } = useTranslation('study');
  return (
    <span className="flex items-center gap-0.5">
      {withToggle && (
        <button type="button" onClick={() => toggleStudyTimer()} className={quietBtn} title={view.toggleLabel} aria-label={view.toggleLabel}>
          <Icon d={view.room.running ? ICON_PAUSE : ICON_PLAY} />
        </button>
      )}
      <button type="button" onClick={() => skipStudyPhase()} className={quietBtn} title={t('actions.skip')} aria-label={t('actions.skip')}>
        <Icon d={ICON_SKIP} />
      </button>
      <button
        type="button"
        onClick={() => resetStudyTimer()}
        className={`${quietBtn} hover:!text-txt-danger hover:bg-notification/15`}
        title={t('room.end')}
        aria-label={t('room.end')}
      >
        <Icon d={ICON_STOP} />
      </button>
    </span>
  );
}

/** Shown on hover and keyboard focus; always on touch screens. */
const revealOnHover = 'opacity-0 group-hover/hud:opacity-100 group-focus-within/hud:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity duration-200';

/** A soft ring that swells once when a phase begins (keyed by phase and round). */
function PhaseFlash({ room }: { room: RoomSession }) {
  return (
    <span
      key={`${room.phase}-${room.round}`}
      className="pointer-events-none absolute inset-0 rounded-[inherit] animate-[study-flash_1.4s_ease-out_1] motion-reduce:animate-none"
      aria-hidden="true"
    />
  );
}

function RingToggle({ view, size, stroke, children }: { view: RoomView; size: number; stroke: number; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={() => toggleStudyTimer()}
      className="rounded-full transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
      title={view.toggleLabel}
      aria-label={`${view.phaseLabel} ${view.clock}. ${view.toggleLabel}`}
    >
      <StudyRing progress={view.progress} size={size} stroke={stroke} focus={view.focus}>{children}</StudyRing>
    </button>
  );
}

const phaseText = (focus: boolean) => (focus ? 'text-study-focus' : 'text-study-break');

/** The default: a glass capsule with the ring, the clock, who is in focus and the actions. */
function CapsuleHud({ view }: { view: RoomView }) {
  return (
    <div className={`relative glass-bubble study-hud ${view.focus ? '' : 'study-on-break'} rounded-full flex items-center gap-3 pl-1.5 pr-2 py-1.5 max-w-full`}>
      <PhaseFlash room={view.room} />
      <RingToggle view={view} size={40} stroke={3}>
        <Icon d={view.room.running ? ICON_PAUSE : ICON_PLAY} size={14} className={phaseText(view.focus)} />
      </RingToggle>
      <div className="min-w-0" role="timer" aria-live="off">
        <div className="flex items-center gap-2">
          <span className={`study-tag text-[10px] font-bold uppercase tracking-[0.14em] ${phaseText(view.focus)}`}>{view.stateLabel}</span>
          <StudyRoundDots done={view.room.round % view.every} total={view.every} focus={view.focus} />
        </div>
        <div className={`study-clock font-display text-[22px] leading-none font-semibold tracking-tight text-txt-primary ${view.room.running ? '' : 'opacity-60'}`}>
          {view.clock}
        </div>
      </div>
      <FocusAvatars people={view.focusing} label={view.focusingLabel} />
      <HudActions view={view} />
    </div>
  );
}

/** Just the clock over the video, legible on any picture; actions on hover. */
function MinimalHud({ view }: { view: RoomView }) {
  return (
    <div className={`relative flex items-center gap-2 px-1 ${view.focus ? '' : 'study-on-break'}`}>
      <div className="min-w-0 [text-shadow:0_1px_10px_rgb(0_0_0/0.85),0_0_2px_rgb(0_0_0/0.6)]" role="timer" aria-live="off">
        <button
          type="button"
          onClick={() => toggleStudyTimer()}
          className="block text-left rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
          title={view.toggleLabel}
          aria-label={`${view.phaseLabel} ${view.clock}. ${view.toggleLabel}`}
        >
          <span className={`study-tag block text-[10px] font-bold uppercase tracking-[0.16em] ${phaseText(view.focus)}`}>{view.stateLabel}</span>
          <span className={`study-clock block font-display text-[30px] leading-none font-semibold tracking-tight text-white ${view.room.running ? '' : 'opacity-60'}`}>
            {view.clock}
          </span>
        </button>
        <span className="mt-1.5 block h-[2px] w-full rounded-full bg-white/20 overflow-hidden" aria-hidden="true">
          <span className={`block h-full ${view.focus ? 'bg-study-focus' : 'bg-study-break'} transition-[width] duration-300 ease-linear`} style={{ width: `${view.progress * 100}%` }} />
        </span>
      </div>
      <span className={`glass-bubble rounded-full px-1 py-0.5 ${revealOnHover}`}>
        <HudActions view={view} withToggle />
      </span>
    </div>
  );
}

/** A big dial with the clock inside, made for a corner. */
function DialHud({ view, alignEnd }: { view: RoomView; alignEnd: boolean }) {
  return (
    <div className={`flex flex-col gap-1.5 ${alignEnd ? 'items-end' : 'items-start'} ${view.focus ? '' : 'study-on-break'}`}>
      <div className="relative glass-bubble study-hud study-hud-round rounded-full p-1.5">
        <PhaseFlash room={view.room} />
        <RingToggle view={view} size={116} stroke={5}>
          <span className="flex flex-col items-center gap-1" role="timer" aria-live="off">
            <span className={`study-tag text-[9px] font-bold uppercase tracking-[0.16em] ${phaseText(view.focus)}`}>{view.stateLabel}</span>
            <span className={`study-clock font-display text-[26px] leading-none font-semibold tracking-tight text-txt-primary ${view.room.running ? '' : 'opacity-60'}`}>{view.clock}</span>
            <StudyRoundDots done={view.room.round % view.every} total={view.every} focus={view.focus} />
          </span>
        </RingToggle>
      </div>
      <span className={`glass-bubble rounded-full flex items-center gap-1.5 pl-2 pr-1 py-0.5 ${revealOnHover}`}>
        <FocusAvatars people={view.focusing} label={view.focusingLabel} />
        <HudActions view={view} />
      </span>
    </div>
  );
}

/** A thin progress line along the stage's top edge and a small chip; the quietest style. */
function BarHud({ view }: { view: RoomView }) {
  return (
    <div className={`w-full ${view.focus ? '' : 'study-on-break'}`}>
      <div className="relative h-[3px] w-full bg-white/10" aria-hidden="true">
        <div
          className={`h-full ${view.focus ? 'bg-study-focus' : 'bg-study-break'} shadow-[0_0_10px_rgb(var(--study-phase)/0.7)] transition-[width] duration-300 ease-linear`}
          style={{ width: `${view.progress * 100}%` }}
        />
      </div>
      <div className="flex justify-end px-3 pt-2">
        <div className="pointer-events-auto relative glass-bubble study-hud rounded-full flex items-center gap-2 pl-3 pr-1 py-1 animate-[study-hud-in_280ms_ease-out] motion-reduce:animate-none">
          <PhaseFlash room={view.room} />
          <span className={`study-tag text-[10px] font-bold uppercase tracking-[0.14em] ${phaseText(view.focus)}`}>{view.stateLabel}</span>
          <span className={`study-clock text-sm font-semibold tabular-nums text-txt-primary ${view.room.running ? '' : 'opacity-60'}`} role="timer" aria-live="off">{view.clock}</span>
          <HudActions view={view} withToggle />
        </div>
      </div>
    </div>
  );
}

/**
 * The room session over the call stage, for everyone in the call. Each person
 * picks how it looks and where it sits (study settings, or the call's view
 * menu); the time is the room's, the same for all. In fullscreen it steps
 * below the header while the header shows, and back up when it hides, so it
 * is always in view and never covered. Nothing shows while the call has no
 * session (the call bar's study button starts one).
 */
export function StudyRoomHud({ fullscreen = false, revealed = true }: { fullscreen?: boolean; revealed?: boolean }) {
  const { t } = useTranslation('study');
  const room = useStudyPeersStore((s) => s.room);
  const style = useStudyStore((s) => s.settings.hudStyle);
  const position = useStudyStore((s) => s.settings.hudPosition);
  const now = useTicker(room?.running ?? false);
  const focusing = useFocusing(now);
  if (!room || style === 'hidden') return null;

  const focus = room.phase === 'focus';
  const remaining = roomRemainingMs(room, now);
  const phaseLabel = t(`phase.${room.phase}`);
  const view: RoomView = {
    room,
    focus,
    clock: formatClock(remaining),
    progress: room.targetMs > 0 ? Math.max(0, Math.min(1, 1 - remaining / room.targetMs)) : 0,
    every: Math.max(1, room.lengths.roundsBeforeLongBreak),
    phaseLabel,
    stateLabel: room.running ? phaseLabel : t('timer.paused'),
    toggleLabel: room.running ? t('actions.pause') : t('actions.resume'),
    focusing,
    focusingLabel: t('group.studyingNow', { n: focusing.length }),
  };

  const headerOffset = fullscreen && revealed ? FULLSCREEN_HEADER_PX : 0;
  if (style === 'bar') {
    return (
      <div
        role="region"
        aria-label={t('room.label')}
        {...{ [VOICE_CHROME_ATTR]: '' }}
        className="group/hud pointer-events-none absolute inset-x-0 z-20 transition-[top] duration-300 ease-out motion-reduce:transition-none"
        style={{ top: headerOffset }}
      >
        <BarHud view={view} />
      </div>
    );
  }

  const bottom = position === 'bottomLeft' || position === 'bottomRight';
  const justify = position === 'top' ? 'justify-center' : position === 'topLeft' || position === 'bottomLeft' ? 'justify-start' : 'justify-end';
  const placement: CSSProperties = bottom ? { bottom: fullscreen ? 24 : 18 } : { top: headerOffset + EDGE_PX };
  return (
    <div
      className={`pointer-events-none absolute inset-x-3 z-20 flex ${justify} transition-[top,bottom] duration-300 ease-out motion-reduce:transition-none`}
      style={placement}
    >
      <div
        role="region"
        aria-label={t('room.label')}
        {...{ [VOICE_CHROME_ATTR]: '' }}
        className="group/hud pointer-events-auto max-w-full animate-[study-hud-in_280ms_ease-out] motion-reduce:animate-none"
      >
        {style === 'minimal' ? <MinimalHud view={view} />
          : style === 'dial' ? <DialHud view={view} alignEnd={justify === 'justify-end'} />
            : <CapsuleHud view={view} />}
      </div>
    </div>
  );
}

function OpenStudyPageButton({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation('study');
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => {
        onOpen();
        navigate('/study');
      }}
      className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-txt-secondary hover:text-txt-primary hover:bg-interactive-hover transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
    >
      <Icon d={ICON_STUDY} size={14} />
      <span className="truncate">{t('dock.open')}</span>
    </button>
  );
}

function StudyRoomPopover({
  room,
  anchorRef,
  onClose,
}: {
  room: RoomSession;
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const { t } = useTranslation('study');
  const popoverRef = useRef<HTMLDivElement>(null);
  const portalContainer = usePortalContainer();
  const inRouter = useInRouterContext();
  const { style } = useFloatingPosition(anchorRef, popoverRef, { placement: 'top', offset: 12, enabled: true });
  const now = useTicker(room.running);
  const focus = room.phase === 'focus';
  const remaining = roomRemainingMs(room, now);
  const stateLabel = room.running ? t(`phase.${room.phase}`) : t('timer.paused');
  const toggleLabel = room.running ? t('actions.pause') : t('actions.resume');

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (anchorRef.current?.contains(target)) return;
      if (popoverRef.current && !popoverRef.current.contains(target)) onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [anchorRef, onClose]);

  const itemBtn = 'w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-txt-primary hover:bg-interactive-hover transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={t('room.label')}
      data-testid="study-room-popover"
      {...{ [VOICE_CHROME_ATTR]: '' }}
      style={style}
      className={`glass study-hud ${focus ? '' : 'study-on-break'} z-[70] w-60 rounded-2xl p-2.5 shadow-2xl border border-white/[0.08]`}
    >
      <div className="flex items-baseline justify-between gap-2 px-1.5 pb-2 mb-1.5 border-b border-white/[0.07]">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-txt-primary truncate">{t('room.title')}</div>
          <div className={`study-tag text-[10px] font-bold uppercase tracking-[0.14em] ${phaseText(focus)}`}>
            {stateLabel}
          </div>
        </div>
        <span className={`study-clock font-display text-lg font-semibold tabular-nums ${phaseText(focus)} ${room.running ? '' : 'opacity-60'}`}>
          {formatClock(remaining)}
        </span>
      </div>
      <div className="space-y-0.5">
        <button type="button" onClick={() => toggleStudyTimer()} className={itemBtn}>
          <Icon d={room.running ? ICON_PAUSE : ICON_PLAY} size={14} />
          <span>{toggleLabel}</span>
        </button>
        <button type="button" onClick={() => skipStudyPhase()} className={itemBtn}>
          <Icon d={ICON_SKIP} size={14} />
          <span>{t('actions.skip')}</span>
        </button>
        {inRouter && <OpenStudyPageButton onOpen={onClose} />}
      </div>
      <div className="mt-2 pt-2 border-t border-white/[0.07]">
        <button
          type="button"
          onClick={() => {
            resetStudyTimer();
            onClose();
          }}
          className="w-full flex items-center justify-center gap-1.5 rounded-lg bg-notification px-3 py-2 text-xs font-semibold text-white hover:brightness-110 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <Icon d={ICON_STOP} size={14} />
          <span>{t('room.end')}</span>
        </button>
      </div>
    </div>,
    portalContainer,
  );
}

/**
 * The call bar's study button: idle starts the room session right away; active
 * opens a quick control popover (pause/resume, skip, open study page, and an
 * immediate 1-click "End for everyone" button that also works when the HUD is hidden).
 */
export function StudyRoomButton({ className, activeClassName }: { className: string; activeClassName: string }) {
  const { t } = useTranslation('study');
  const room = useStudyPeersStore((s) => s.room);
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!room) setOpen(false);
  }, [room]);

  const label = !room ? t('bar.start') : t('room.label');
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={() => {
          if (!room) startStudyTimer();
          else setOpen((prev) => !prev);
        }}
        className={room ? activeClassName : className}
        title={label}
        aria-label={label}
        aria-pressed={room !== null}
        aria-haspopup={room ? 'dialog' : undefined}
        aria-expanded={room ? open : undefined}
      >
        <Icon d={ICON_STUDY} size={20} />
      </button>
      {room && open && <StudyRoomPopover room={room} anchorRef={btnRef} onClose={close} />}
    </>
  );
}

/** A miniature of each style, for the picker. */
const STYLE_PREVIEW: Record<StudyHudStyle, ReactNode> = {
  capsule: (
    <svg viewBox="0 0 48 28" className="w-12 h-7" aria-hidden="true">
      <rect x="4" y="9" width="40" height="10" rx="5" fill="currentColor" opacity="0.25" />
      <circle cx="10" cy="14" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <rect x="16" y="12" width="14" height="4" rx="1" fill="currentColor" />
    </svg>
  ),
  minimal: (
    <svg viewBox="0 0 48 28" className="w-12 h-7" aria-hidden="true">
      <rect x="12" y="8" width="24" height="8" rx="1.5" fill="currentColor" />
      <rect x="12" y="19" width="24" height="1.5" rx="0.75" fill="currentColor" opacity="0.4" />
      <rect x="12" y="19" width="14" height="1.5" rx="0.75" fill="currentColor" />
    </svg>
  ),
  dial: (
    <svg viewBox="0 0 48 28" className="w-12 h-7" aria-hidden="true">
      <circle cx="24" cy="14" r="10" fill="none" stroke="currentColor" strokeWidth="2" opacity="0.3" />
      <path d="M24 4a10 10 0 0 1 9.5 13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <rect x="19" y="12" width="10" height="4" rx="1" fill="currentColor" />
    </svg>
  ),
  bar: (
    <svg viewBox="0 0 48 28" className="w-12 h-7" aria-hidden="true">
      <rect x="2" y="4" width="44" height="2" fill="currentColor" opacity="0.3" />
      <rect x="2" y="4" width="26" height="2" fill="currentColor" />
      <rect x="30" y="9" width="14" height="6" rx="3" fill="currentColor" opacity="0.6" />
    </svg>
  ),
  hidden: (
    <svg viewBox="0 0 48 28" className="w-12 h-7" aria-hidden="true">
      <rect x="10" y="6" width="28" height="16" rx="3" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.5" />
      <path d="M12 22L36 6" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  ),
};

const POSITION_DOT: Record<StudyHudPosition, string> = {
  topLeft: 'top-1 left-1',
  top: 'top-1 left-1/2 -translate-x-1/2',
  topRight: 'top-1 right-1',
  bottomLeft: 'bottom-1 left-1',
  bottomRight: 'bottom-1 right-1',
};

/** Pick your own look and place for the room session; the time stays shared. */
export function StudyHudPicker() {
  const { t } = useTranslation('study');
  const room = useStudyPeersStore((s) => s.room);
  const style = useStudyStore((s) => s.settings.hudStyle);
  const position = useStudyStore((s) => s.settings.hudPosition);
  const updateSettings = useStudyStore((s) => s.updateSettings);
  const positionFixed = style === 'bar' || style === 'hidden';
  const tile = 'flex flex-col items-center gap-1 rounded-lg px-1 py-2 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  return (
    <div>
      <div role="radiogroup" aria-label={t('hud.styleTitle')} className="grid grid-cols-5 gap-1">
        {STUDY_HUD_STYLES.map((option) => {
          const selected = style === option;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => updateSettings({ hudStyle: option })}
              title={t(`hud.style.${option}.description`)}
              className={`${tile} ${selected ? 'bg-accent-primary/20 text-txt-primary ring-1 ring-accent-primary/60' : 'text-txt-secondary hover:bg-interactive-hover hover:text-txt-primary'}`}
            >
              {STYLE_PREVIEW[option]}
              <span className="font-medium leading-tight">{t(`hud.style.${option}.label`)}</span>
            </button>
          );
        })}
      </div>
      <p className="mt-1.5 text-[11px] leading-snug text-txt-tertiary">{t(`hud.style.${style}.description`)}</p>
      <div className={`mt-2.5 flex items-center justify-between gap-3 ${positionFixed ? 'opacity-40' : ''}`}>
        <span className="text-xs text-txt-secondary">{t('hud.positionTitle')}</span>
        <div role="radiogroup" aria-label={t('hud.positionTitle')} className="flex gap-1">
          {STUDY_HUD_POSITIONS.map((option) => {
            const selected = position === option;
            return (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={positionFixed}
                onClick={() => updateSettings({ hudPosition: option })}
                title={t(`hud.position.${option}`)}
                aria-label={t(`hud.position.${option}`)}
                className={`relative w-9 h-6 rounded-md border transition-colors disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary ${
                  selected ? 'border-accent-primary/70 bg-accent-primary/15' : 'border-white/10 hover:border-white/25'
                }`}
              >
                <span className={`absolute h-1.5 w-2.5 rounded-sm ${selected ? 'bg-study-focus' : 'bg-white/40'} ${POSITION_DOT[option]}`} aria-hidden="true" />
              </button>
            );
          })}
        </div>
      </div>
      <p className="mt-2 text-[11px] leading-snug text-txt-tertiary">{t('hud.synced')}</p>
      {room && (
        <button
          type="button"
          onClick={() => resetStudyTimer()}
          className="mt-3 w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-notification/15 px-3 py-2 text-xs font-semibold text-txt-danger hover:bg-notification hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <Icon d={ICON_STOP} size={14} />
          <span>{t('room.end')}</span>
        </button>
      )}
    </div>
  );
}
