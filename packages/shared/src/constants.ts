// ─── Streaming Constants ─────────────────────────────────────────────────────

export const STANDARD_RESOLUTIONS = [540, 720, 1080, 1440, 2160] as const;
export type StandardResolution = (typeof STANDARD_RESOLUTIONS)[number];
export type Resolution = StandardResolution | 'native';

export const ALL_RESOLUTIONS: readonly Resolution[] = [...STANDARD_RESOLUTIONS, 'native'];

export const STANDARD_FRAMERATES = [30, 45, 60, 75, 90, 120] as const;
export type Framerate = (typeof STANDARD_FRAMERATES)[number];

export const WIDTH_MAP: Record<StandardResolution, number> = {
  540: 960,
  720: 1280,
  1080: 1920,
  1440: 2560,
  2160: 3840,
};

export const RESOLUTION_LABELS: Record<Resolution, string> = {
  540: '540p',
  720: '720p',
  1080: '1080p',
  1440: '1440p',
  2160: '4K',
  native: 'Native',
};

export const HIGH_END_RESOLUTION_THRESHOLD = 1440;
export const HIGH_END_FRAMERATE_THRESHOLD = 75;

// Hand-tuned VP9 screen share bitrates in kbps per resolution/framerate combo.
// All bitrate math operates in kbps; conversion to bps happens only at the WebRTC encoding boundary.
// The 2160 row is sized for 4K60 screen content with motion (games, video):
// 2.25x the pixels of 1440p, and below ~35 Mbps a 4K60 VP9 encode visibly
// drops detail on fast scenes. The instance's maxBitrateKbps still caps it.
export const BITRATE_MATRIX_KBPS: Record<number, Record<number, number>> = {
  540:  { 30: 1500, 45: 2000, 60: 2500, 75: 2800, 90: 3200, 120: 4000 },
  720:  { 30: 3000, 45: 3500, 60: 4000, 75: 4500, 90: 5000, 120: 6000 },
  1080: { 30: 6000, 45: 7000, 60: 8000, 75: 9000, 90: 10000, 120: 12000 },
  1440: { 30: 10000, 45: 12000, 60: 14000, 75: 16000, 90: 18000, 120: 22000 },
  2160: { 30: 24000, 45: 30000, 60: 36000, 75: 42000, 90: 48000, 120: 60000 },
};

// ─── Channel Constants ───────────────────────────────────────────────────────

export const CHANNEL_NAME_MIN_LENGTH = 1;
export const CHANNEL_NAME_MAX_LENGTH = 100;

/**
 * The form a space channel name is stored in: trimmed, lowercased, each run of
 * whitespace replaced by one dash. The server applies it on create and rename,
 * and the client applies it to tell whether an edited name changes anything.
 */
export function normalizeChannelName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '-');
}

export const CATEGORY_NAME_MIN_LENGTH = 1;
export const CATEGORY_NAME_MAX_LENGTH = 100;

/** The form a category name is stored in: trimmed, case and spacing kept. */
export function normalizeCategoryName(name: string): string {
  return name.trim();
}

// ─── Group DM Constants ──────────────────────────────────────────────────────

export const GROUP_DM_NAME_MAX_LENGTH = 50;
export const GROUP_DM_NAME_MIN_LENGTH = 1;
export const GROUP_DM_ICON_MAX_BYTES = 8 * 1024 * 1024; // 8 MB
export const GROUP_DM_ICON_MIME_PREFIX = 'image/';

// ─── Scheduled Session (Space Event) Constants ──────────────────────────────

export const SPACE_EVENT_TITLE_MIN_LENGTH = 1;
export const SPACE_EVENT_TITLE_MAX_LENGTH = 100;
export const SPACE_EVENT_DESCRIPTION_MAX_LENGTH = 1000;

/** How far ahead a session may be scheduled, in days. */
export const SPACE_EVENT_MAX_LEAD_DAYS = 365;
export const SPACE_EVENT_MAX_LEAD_MS = SPACE_EVENT_MAX_LEAD_DAYS * 24 * 60 * 60 * 1000;

/** The "starting soon" reminder fires this long before `startsAt`. */
export const SPACE_EVENT_REMINDER_LEAD_MS = 15 * 60 * 1000;

/**
 * How long a session without an `endsAt` counts as live after it starts.
 * Past this it is over: it leaves the upcoming list and stops taking RSVPs.
 */
export const SPACE_EVENT_OPEN_ENDED_LIVE_MS = 2 * 60 * 60 * 1000;

/** The three answers a member can give to a session. */
export const SPACE_EVENT_RSVP_STATUSES = ['going', 'maybe', 'declined'] as const;

/** The form a session title is stored in: trimmed, case and inner spacing kept. */
export function normalizeSpaceEventTitle(title: string): string {
  return title.trim();
}

/** The form a session description is stored in: trimmed. */
export function normalizeSpaceEventDescription(description: string): string {
  return description.trim();
}

/**
 * When a session stops being upcoming or live: its `endsAt`, or
 * `SPACE_EVENT_OPEN_ENDED_LIVE_MS` after it starts when it has none. Server
 * and client both read it, so the list, the RSVP gate and the live badge agree.
 */
export function spaceEventEffectiveEnd(event: { startsAt: number; endsAt: number | null }): number {
  return event.endsAt ?? event.startsAt + SPACE_EVENT_OPEN_ENDED_LIVE_MS;
}
