/**
 * Capacity estimate for a self-hosted instance.
 *
 * `recommendCapacity` turns the resources an instance has (RAM and CPU given to
 * the container, the owner's internet upload, free disk) into a rough answer to
 * "how many people can use this at once". It is an ESTIMATE, not a measurement:
 * every constant below is a conservative starting point chosen so that the
 * answer errs on the low side, and none of them was benchmarked on a specific
 * machine. Real capacity depends on the codecs clients negotiate, how many
 * people speak at once, the CPU model and what else the host is running. A
 * caller must present the result as an estimate and never as a guarantee.
 *
 * Model. Three steps, in this order:
 *
 * 1. Accounts. `users` is how many accounts can be connected at once, bounded
 *    by memory, CPU (API and WebSocket work) and disk. The uplink does NOT
 *    bound it: a connected account that is not in a call sends almost nothing,
 *    so a slow line cannot cap who may be online.
 * 2. Voice. `concurrentVoice` is VOICE_FRACTION of the accounts, but never more
 *    participants than the media egress carries (the smaller of the SFU's
 *    forwarding capacity and the usable uplink, at
 *    VOICE_EGRESS_KBPS_PER_PARTICIPANT each). Voice has priority over screen
 *    shares.
 * 3. Screen shares. What the egress has left after voice, divided by the
 *    bitrate of one share, is the number of viewer streams. Shares run at
 *    SHARE_FRACTION_OF_VOICE of the voice participants, but never so many that
 *    a share would have fewer than REFERENCE_VIEWERS viewers (while at least
 *    one share fits); `viewersPerShare` divides the streams by the shares
 *    actually running. A bitrate of 0 costs nothing, so viewers are then
 *    capped only by the people in voice.
 *
 * `limitingFactor` names what bound the result: the account limit (cpu,
 * memory or disk) or, when the media egress is what keeps voice below its
 * usual share of the accounts, `cpu` (SFU forwarding) or `uplink`.
 *
 * The function is pure and total. Every output is a non-negative integer.
 * `users`, `concurrentVoice` and `concurrentUploads` never decrease when the
 * instance gets more RAM, cores, uplink or disk. The screen-share outputs do
 * not have that guarantee on purpose: more accounts means more voice, and
 * voice is served first, so it can take the egress a share would have used.
 * `screenShareKbps` and `maxUploadMb` are loads, not resources: raising them
 * may lower the screen-share and upload outputs. Non-finite or negative inputs
 * count as zero, so a bad input can only lower the answer.
 */

// ---------------------------------------------------------------------------
// Heuristic constants (starting points, not measurements)
// ---------------------------------------------------------------------------

/** MB of the container's RAM taken by the app, the database cache and the SFU before the first user connects. */
export const BASE_OVERHEAD_MB = 768;
/** MB of RAM per connected account: WebSocket session, presence, caches, message hydration. */
export const MB_PER_CONNECTED_USER = 12;
/** MB of RAM per participant in a voice call: SFU transport and track state. */
export const MB_PER_VOICE_PARTICIPANT = 8;
/** Connected accounts one CPU core serves for the API and WebSocket work, ignoring media. */
export const USERS_PER_CORE = 60;
/** kbps of media the SFU can forward per CPU core. Forwarding is mostly packet copying, so this is generous next to encoding. */
export const SFU_FORWARD_KBPS_PER_CORE = 200_000;
/** Share of the owner's upload that may be used: the rest is headroom for the home network and bursts. */
export const UPLINK_USABLE_FRACTION = 0.7;
/** Fraction of connected accounts in a voice call at the same time. */
export const VOICE_FRACTION = 0.2;
/** kbps the SFU sends per voice participant: a few mixed-in active speakers at Opus bitrates. */
export const VOICE_EGRESS_KBPS_PER_PARTICIPANT = 150;
/** Fraction of voice participants that share a screen at the same time. */
export const SHARE_FRACTION_OF_VOICE = 0.1;
/** Viewers a screen share should have, at least, before another share is counted. */
export const REFERENCE_VIEWERS = 3;
/** MB of disk per account: avatars, uploads and the database growth the account causes. */
export const DISK_MB_PER_USER = 200;
/** GB of free disk never counted as usable. */
export const DISK_RESERVE_GB = 2;
/** Share of the usable free disk that in-flight uploads may occupy at once. */
export const DISK_UPLOAD_SHARE = 0.25;
/** Share of the container's RAM that in-flight uploads may occupy at once. */
export const UPLOAD_MEMORY_FRACTION = 0.2;
/** MB of RAM per upload before its size counts: request state and the thumbnail pipeline. */
export const UPLOAD_BASE_MB = 48;
/** Fraction of an upload's size held in RAM at a time (chunk buffers, thumbnail decode). */
export const UPLOAD_BUFFER_FACTOR = 0.25;
/** Uploads one CPU core handles at once (checksums, thumbnails). */
export const UPLOADS_PER_CORE = 2;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface CapacityInput {
  /** RAM given to the app container, in GB. */
  memoryGb: number;
  /** CPU cores given to the app container. */
  cpuCores: number;
  /** The owner's internet upload in Mbps, or null when unknown (the uplink is then not counted). */
  uplinkMbps: number | null;
  /** Bitrate of one screen share, in kbps (the instance's current maximum). */
  screenShareKbps: number;
  /** Largest allowed upload, in MB. */
  maxUploadMb: number;
  /** Free disk where the data lives, in GB, or null when unknown (the disk is then not counted). */
  diskFreeGb: number | null;
}

export type CapacityLimitingFactor = 'cpu' | 'memory' | 'uplink' | 'disk';

/** Machine-readable remarks; the caller maps each code to a translated sentence. */
export type CapacityNote =
  | 'estimate'
  | 'uplink_unknown'
  | 'disk_unknown'
  | 'memory_below_baseline'
  | 'no_screen_share_room';

export interface CapacityRecommendation {
  /** Accounts connected at the same time. */
  users: number;
  /** Participants in voice calls at the same time. */
  concurrentVoice: number;
  /** Screen shares running at the same time. */
  screenShares: number;
  /** Viewers each running share can have: the leftover viewer streams divided by the shares running. */
  viewersPerShare: number;
  /** Uploads in flight at the same time. */
  concurrentUploads: number;
  limitingFactor: CapacityLimitingFactor;
  notes: CapacityNote[];
}

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

function nonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function toCount(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function recommendCapacity(input: CapacityInput): CapacityRecommendation {
  const memoryMb = nonNegative(input.memoryGb) * 1024;
  const cores = nonNegative(input.cpuCores);
  const shareKbps = nonNegative(input.screenShareKbps);
  const uploadMb = nonNegative(input.maxUploadMb);
  const uplinkKbps =
    input.uplinkMbps === null || !Number.isFinite(input.uplinkMbps) ? null : nonNegative(input.uplinkMbps) * 1000;
  const diskFreeGb =
    input.diskFreeGb === null || !Number.isFinite(input.diskFreeGb) ? null : nonNegative(input.diskFreeGb);

  const notes: CapacityNote[] = ['estimate'];
  if (uplinkKbps === null) notes.push('uplink_unknown');
  if (diskFreeGb === null) notes.push('disk_unknown');
  if (memoryMb < BASE_OVERHEAD_MB) notes.push('memory_below_baseline');

  const memoryPerUserMb = MB_PER_CONNECTED_USER + VOICE_FRACTION * MB_PER_VOICE_PARTICIPANT;
  const usersByMemory = Math.max(0, memoryMb - BASE_OVERHEAD_MB) / memoryPerUserMb;
  const usersByCpu = cores * USERS_PER_CORE;
  const diskUsableGb = diskFreeGb === null ? null : Math.max(0, diskFreeGb - DISK_RESERVE_GB);
  const usersByDisk = diskUsableGb === null ? Number.POSITIVE_INFINITY : (diskUsableGb * 1024) / DISK_MB_PER_USER;

  // Declaration order is the tie-break: the first factor reaching the minimum wins.
  const candidates: Array<[CapacityLimitingFactor, number]> = [
    ['cpu', usersByCpu],
    ['memory', usersByMemory],
    ['disk', usersByDisk],
  ];
  let limitingFactor: CapacityLimitingFactor = 'cpu';
  let smallest = Number.POSITIVE_INFINITY;
  for (const [factor, count] of candidates) {
    if (count < smallest) {
      smallest = count;
      limitingFactor = factor;
    }
  }
  const users = toCount(smallest);

  // Voice: the usual share of the accounts, cut by what the egress can carry.
  const sfuKbps = cores * SFU_FORWARD_KBPS_PER_CORE;
  const usableUplinkKbps = uplinkKbps === null ? Number.POSITIVE_INFINITY : uplinkKbps * UPLINK_USABLE_FRACTION;
  const egressKbps = Math.min(sfuKbps, usableUplinkKbps);
  const voiceWanted = users * VOICE_FRACTION;
  const voiceByEgress = egressKbps / VOICE_EGRESS_KBPS_PER_PARTICIPANT;
  const concurrentVoice = toCount(Math.min(voiceWanted, voiceByEgress));
  if (toCount(voiceByEgress) < toCount(voiceWanted)) {
    limitingFactor = sfuKbps <= usableUplinkKbps ? 'cpu' : 'uplink';
  }

  // Screen shares: the egress left after voice, over the bitrate of one share.
  const leftoverKbps = Math.max(0, egressKbps - concurrentVoice * VOICE_EGRESS_KBPS_PER_PARTICIPANT);
  const viewerStreams = shareKbps === 0 ? Number.POSITIVE_INFINITY : leftoverKbps / shareKbps;
  const viewerCap = Math.max(0, concurrentVoice - 1);
  let screenShares = 0;
  let viewersPerShare = 0;
  if (concurrentVoice >= 2 && viewerStreams >= 1) {
    const wanted = Math.max(1, toCount(concurrentVoice * SHARE_FRACTION_OF_VOICE));
    if (viewerStreams === Number.POSITIVE_INFINITY) {
      screenShares = wanted;
      viewersPerShare = viewerCap;
    } else {
      screenShares = Math.min(wanted, Math.max(1, toCount(viewerStreams / REFERENCE_VIEWERS)));
      viewersPerShare = Math.min(viewerCap, toCount(viewerStreams / screenShares));
    }
  }
  if (concurrentVoice >= 2 && screenShares === 0) notes.push('no_screen_share_room');

  const perUploadMb = UPLOAD_BASE_MB + uploadMb * UPLOAD_BUFFER_FACTOR;
  const uploadsByMemory = (memoryMb * UPLOAD_MEMORY_FRACTION) / perUploadMb;
  const uploadsByCpu = cores * UPLOADS_PER_CORE;
  const uploadsByDisk = diskUsableGb === null
    ? Number.POSITIVE_INFINITY
    : (diskUsableGb * 1024 * DISK_UPLOAD_SHARE) / Math.max(1, uploadMb);
  const concurrentUploads = Math.min(users, toCount(Math.min(uploadsByMemory, uploadsByCpu, uploadsByDisk)));

  return { users, concurrentVoice, screenShares, viewersPerShare, concurrentUploads, limitingFactor, notes };
}
