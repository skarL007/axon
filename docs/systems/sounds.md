# System Sounds

(The soundboard, which plays user-supplied sounds for a whole voice channel, is
described in its own section below: "Soundboard".)

Single source of truth for the in-app audio cue layer. Files live in
`packages/web/public/sounds/` as **Ogg Vorbis** (`.ogg`). Most cues are wired
to exactly one event; the two `stream_user_*` cues are dual-audience (see
their rows). All cues are self-authored (no third-party/Discord audio).

Source files:
- Controller: `packages/web/src/components/voice/SoundController.tsx`
- Viewer-action cues: `packages/web/src/components/voice/StreamTile.tsx`
  (`handleViewerWatchToggle`)
- Audio engine: `packages/web/src/audio/AudioManager.ts`
- Alert gate (Do Not Disturb): `packages/web/src/utils/alerts.ts`
  (`playAlertSound`, `showAlertNotification`), pure rule `isAlertAllowed` in
  `utils/notificationFilters.ts`; OS notifications raised by
  `packages/web/src/components/NotificationController.tsx`
- Pure helpers: `packages/web/src/utils/notificationFilters.ts`,
  `packages/web/src/utils/streamWatchProtocol.ts`,
  `packages/web/src/utils/voiceSoundTransitions.ts` (mute/deafen cue selection)
- SFX volume: `packages/web/src/utils/sfx.ts` (`getSfxVolume`, `SFX_BASE_VOLUME`)
- Settings: `packages/web/src/stores/voiceStore.ts`
  (`soundEffectVolume`, `messageSoundAllChannels`),
  `packages/web/src/components/modals/settingsPanels/VoicePanel.tsx`

---

## Inventory & Trigger Map

| File | Event | Audience | Trigger |
|---|---|---|---|
| `mute.ogg` | "I am now muted" (any cause) | self | `effectiveMuted` flips true while LK-connected. Effective = self toggle ∪ space-mute ∪ permission-mute. Suppressed when the deafen state also flipped this tick (see Mute/deafen cue selection). |
| `unmute.ogg` | "I am no longer muted" | self | `effectiveMuted` flips false while LK-connected. Suppressed when the deafen state also flipped this tick. |
| `deafen.ogg` | "I am now deafened" | self | `effectiveDeafened` flips true while LK-connected. Takes priority over the coincident mute cue. |
| `undeafen.ogg` | "I am no longer deafened" | self | `effectiveDeafened` flips false while LK-connected. Takes priority over the coincident unmute cue. |
| `camera_on.ogg` | self camera enabled | self | `voiceStore.isCameraOn` flips true. |
| `camera_off.ogg` | self camera disabled | self | `voiceStore.isCameraOn` flips false. |
| `user_join.ogg` | someone (incl. self) joined the voice channel | everyone in call | self `isLiveKitConnected` flips true OR a remote participant appears in `participants[]`. |
| `user_leave.ogg` | a remote participant left voice | everyone in call (excl. the leaver) | a userId disappears from `participants[]`. Suppressed for self (uses `disconnect.ogg`) and during teardown (`justDisconnected` guard). |
| `disconnect.ogg` | self left voice | self | `isLiveKitConnected` flips false. |
| `call_ringing.ogg` | incoming DM call (loop) | callee | `voiceStore.incomingCall !== null`. Loops while ringing; cleaned up on accept/reject/timeout. Alert: withheld on Do Not Disturb (see below). |
| `call_calling.ogg` | outgoing DM call (loop) | caller | `voiceStore.outgoingCall !== null`. |
| `stream_started.ogg` | any participant started a screen share | everyone in call (incl. the streamer) | a userId appears in the `participants[].isScreenSharing` set. |
| `stream_ended.ogg` | any participant stopped a screen share | everyone in call | a userId leaves the `participants[].isScreenSharing` set. |
| `stream_user_joined.ogg` | (a) a viewer started watching **my** stream; (b) **I** started watching someone's stream | streamer **and** the acting viewer | (a) streamer-side: `streamWatchers[selfUserId]` gains a watcher identity. (b) viewer-side: local feedback played by `handleViewerWatchToggle(_, true)` on the explicit "Watch Stream" action. |
| `stream_user_left.ogg` | (a) a viewer stopped watching **my** stream; (b) **I** stopped watching someone's stream | streamer **and** the acting viewer | (a) streamer-side: `streamWatchers[selfUserId]` loses a watcher identity (suppressed for the whole set when self-stream-end fires — see Mechanism Notes). (b) viewer-side: local feedback played by `handleViewerWatchToggle(_, false)` on the explicit "Stop Watching" action. |
| `message.ogg` | new chat message arrived | self | The message is a `message` alert (see "Which messages alert" below). User can flip `messageSoundAllChannels` to fire on every channel. Alert: withheld on Do Not Disturb (see below). |
| `message.ogg` | scheduled-session reminder | self | A `space_event_reminder` arrived (`eventStore.reminders` gained an entry): `SoundController` plays the `event_reminder` alert. Alert: withheld on Do Not Disturb (see below). |

---

## Which messages alert

One predicate decides whether a newly arrived message alerts the user:
`messageAlertsUser(event, { everyMessage })` in `utils/alerts.ts`, over the pure
rule `isMessageAlert` in `utils/notificationFilters.ts`. `SoundController`
calls it before `message.ogg` and `NotificationController` calls it before the
new-message OS notification, so the two outputs cannot drift apart.

**Rule.** Never for the user's own message. Otherwise yes for a DM, and yes for
a message whose content mentions the user (`<@id>`). Every other message does
not alert.

**The user's ids.** The home account's `id`, its `homeUserId`, and the id the
user holds on the channel's instance (`getMyUserIdForOrigin` of the channel's
origin). On a remote instance's channel, the user's own messages carry that
instance's id and mentions of the user are written with it, so without it the
user's own messages there would alert and mentions there would not.

**The every-message preference.** `messageSoundAllChannels` ("Play sound for
every message") widens the sound only. `SoundController` passes it as
`everyMessage`; `NotificationController` does not, so OS notifications stay on
DMs and mentions whatever the preference says.

**Per-channel and per-space settings.** There are none today: no channel or
space mute and no notification level. When one is added it belongs in
`messageAlertsUser`, so both outputs follow it.

**Order.** The predicate decides first, then Do Not Disturb (below) withholds
what it allowed. A batch of events raises at most one sound and at most one
notification, for the first message that alerts.

---

## Do Not Disturb

Three alert kinds exist: they draw attention to something another person did,
or (for `event_reminder`) to a session the user said they would attend.
Every other cue is feedback on the user's own action or on the call they are
in. Only alerts are subject to the user's status.

| Alert kind (`AlertKind`) | Cue | OS notification |
|---|---|---|
| `message` | `message.ogg` | new-message notification (window unfocused) |
| `incoming_call` | `call_ringing.ogg` loop | "is calling you" notification (window unfocused) |
| `event_reminder` | `message.ogg` | "Starting soon" / "Starting now" notification for a scheduled session the user answered going or maybe (window unfocused). The in-app toast with Join is shown regardless, like the incoming-call card (spaces.md, "Scheduled Sessions") |

**Rule.** While the user's status is `dnd`, both outputs of every alert kind
are withheld. `online` and `idle` do not suppress anything, and neither does an
unknown status (no user loaded yet).

**What still happens on `dnd`:**
- Unread state, unread counts and the desktop badge (`set-badge-count`) keep
  updating. They are silent and are not routed through the gate.
- The in-app incoming-call card still appears, so the call can be answered;
  only the ringing loop and the OS notification are withheld.
- Own-action and in-call cues are untouched: mute/unmute, deafen/undeafen,
  camera, join/leave/disconnect, stream started/ended, watcher cues, and the
  outgoing `call_calling` loop.

Messages follow Discord, where Do Not Disturb silences notifications and their
sounds while badges keep counting. Calls are withheld too because the ringing
loop is the most intrusive cue the app has, and the call is not lost: the card
stays visible and the caller keeps hearing `call_calling` until it is answered
or times out. Letting calls through Do Not Disturb would be a change to the
`incoming_call` case of `isAlertAllowed`, not to any call site.

**Ringing is a state, not an event.** The `call_ringing` loop plays exactly
while a call is waiting and `incoming_call` alerts are allowed. `SoundController`
re-evaluates that on every voice-store tick and on every change of the user's
own status, so switching to `dnd` mid-ring stops the loop at once, and leaving
`dnd` while the call is still ringing starts it. The loop stands for "a call is
waiting for you right now"; a user who just left Do Not Disturb has asked to be
reachable, and the call they would otherwise miss is still there. The OS
notification is different: it is one-shot at the start of the call and is not
raised again when the user leaves `dnd`, because the in-app card already shows
the waiting call.

**One decision point.** The rule lives in `isAlertAllowed(kind, selfStatus)`
(`utils/notificationFilters.ts`, pure). Callers never test the status
themselves: they raise an alert through `playAlertSound(kind)` or
`showAlertNotification(kind, ...)` (`utils/alerts.ts`), which read the status
at the moment of the alert, so a status change applies to the next alert
without re-subscribing. A new alert source gets a new `AlertKind`, and the
compiler then requires `isAlertAllowed` and the kind-to-cue table to cover it.

**Whose status.** The gate reads the user's chosen status through
`selectMyChosenStatus`, from the account that owns it. Which account that is,
and why no other instance's view of the user counts, is stated once in
activity-presence.md ("The client's copy of the user's own status"). One status
covers every connected instance, as it does in Discord.

**Desktop.** The gate runs in the renderer, before `window.backspace.showNotification`
is called; the preload and main process are unchanged. Any desktop build works
with it, and the rule reaches desktop users when their instance serves the new
renderer, not when the app updates. The main process's own update-available
notifications are not chat alerts and do not consult the status.

---

## Mechanism Notes

### Effective-mute / deafen gating

`SoundController` computes `effectiveMuted` and `effectiveDeafened` on each
voice-store transition. The formulas mirror `useLiveKit.ts` (line ~322):

```
effectiveMuted    = isMuted    || spaceMutedUserIds.has(key) || permissionMutedUserIds.has(key)
effectiveDeafened = isDeafened || spaceDeafenedUserIds.has(key)
```

Where `key = "${spaceId}:${userId}"` for the current voice channel.

**LK-connect-boundary rule:** the cue only fires when **both** the previous and
current samples were captured while `isLiveKitConnected === true`. This prevents
a phantom mute cue on join (where you might be pre-muted by a moderator before
ever entering the channel — the `effectiveMuted` flag flips true *after*
connect because the keyed lookup resolves only once `currentVoiceChannelId` is
set). Mid-call mod-mute remains audible.

### Mute/deafen cue selection

Deafening is not independent of muting: `voiceStore.toggleDeafen` flips
`isMuted` together with `isDeafened` in a single atomic `set()` (deafen ⇒
muted, undeafen ⇒ unmuted), mirroring Discord. SoundController samples both
effective states on the same store tick, so firing a cue per changed flag would
play `mute` **and** `deafen` at once when the user hits deafen.

`selectVoiceStateSound(prev, next)` (`utils/voiceSoundTransitions.ts`) resolves
this to a single cue: if the deafen state changed it returns `deafen`/`undeafen`
and the coincident mute change is treated as a side effect and suppressed;
otherwise a mute change returns `mute`/`unmute`. Pure helper, unit-tested.

### Viewer-side watch feedback

`stream_user_joined` / `stream_user_left` also play on the **viewer's own**
machine as feedback for an explicit watch/stop action, via
`handleViewerWatchToggle` in `StreamTile.tsx` — the same chokepoint that
broadcasts the `stream_watch` ping. The cue is played directly (not derived
from a `watchingStreams` diff) for two reasons: (1) automatic teardown paths
(streamer stops sharing, participant disconnect) mutate `watchingStreams`
without being the viewer's action and must stay silent on the viewer side —
they already get `stream_ended`; (2) a direct local play is independent of the
data-channel round-trip to the streamer, so the viewer gets identical feedback
on every platform (Safari and the Electron desktop app alike). This is
orthogonal to the streamer-side diff below, which fires on a *different*
machine for that streamer's watcher set — the two never double on one client.

### Playback envelope (anti-pop)

`AudioManager.playSound` wraps every cue in a short gain envelope — a 10ms
fade-in on start and (for non-looping cues) a 10ms fade-out before the buffer
ends. Starting a buffer at a non-zero sample amplitude produces an audible
click/pop; the envelope removes it. Most noticeable on the looping call cues
(`call_calling` / `call_ringing`), which previously popped on every start.
Mirrors the envelope already used by `playTestTone`.

### Viewer tracking — data-channel protocol

LiveKit JS 2.17 does **not** expose per-subscriber events on the publisher
side: `LocalTrackSubscribed` only fires for the *first* subscriber and has no
unsubscribe twin; there is no public `numSubscribers` API. Axon uses a
small data-channel ping instead, mirroring the existing `deafen` pattern in
`useLiveKit.ts`.

**Wire format** (`streamWatchProtocol.ts`), two message types:
```ts
interface StreamWatchPayload {
  type: 'stream_watch';
  target: string;   // streamer userId
  watching: boolean;
}

interface StreamRepublishPayload {
  type: 'stream_republish';   // sender is the sharer; no other fields
}
```

`stream_republish` is sent by a sharer right before a codec change unpublishes
its screen share to publish the same capture again (`republishScreenShare`).
It does not touch the watcher sets. It tells viewers that the removal that
follows is not the share ending. They keep watching, the sharer stays in the
`participants[].isScreenSharing` set across the gap, and so **neither
`stream_ended` nor `stream_started` plays for anyone but the sharer**. If no
new publication arrives within 15 s, the share ends and `stream_ended` plays
then. The receiving state machine and the mixed-version rules are in
`docs/systems/voice.md` (Screen Sharing → "Viewers across a republish").

The same data channel also carries `{ type: 'cinema_reaction', emoji }`, the
floating reactions of cinema mode. It plays no sound and touches no watcher
set; its allowlist, rate limits and receiver are in `docs/systems/voice.md`
("Cinema Mode", "Floating reactions"). Older clients ignore it, as it matches
none of the types above.

**Senders.** `StreamTile.tsx` is the **only** broadcast site, and only on
explicit user actions:
- "Watch Stream" / "Stop Watching" context-menu items.
- Click-to-watch handler.

The viewer-side automatic-teardown paths in `useLiveKit.ts`
(`LocalTrackUnpublished` for self, `TrackUnpublished` for the streamer's
removed track) call `voiceStore.unwatchStream` directly and **do not**
broadcast. This is deliberate: if they did, a streamer who just stopped
sharing would receive a flurry of `watching: false` pings from every former
viewer and play `stream_user_left` on top of their own `stream_ended` cue.

**Receiver.** `useLiveKit.handleDataReceived` parses the payload and calls
`voiceStore.recordStreamWatch(target, watcherIdentity, watching)`.
`SoundController` watches `streamWatchers[selfUserId]` for diff transitions
and fires the streamer-only sounds.

**Crash / drop cleanup.** `RoomEvent.ParticipantDisconnected` evicts the
disconnecting participant identity from every watcher set
(`voiceStore.evictWatcher`). The `stream_user_left` cue plays on the streamer
side at that point.

**Self-stream-end suppression.** When the streamer themselves stops sharing,
SoundController detects this in the same set-diff that fires `stream_ended`
and synchronously calls `clearStreamWatchers(myUserId)`. The watcher diff is
gated on `selfIsSharing` (which is now false), so neither the outer
subscriber tick nor the re-entered subscriber tick triggered by the clear
fires any per-watcher sound. The same gate also makes a stop-then-restart
cycle fire `clearStreamWatchers` on `selfStreamJustStarted`, dropping any
stale watcher entries from the previous run.

**Why not `LocalTrackSubscribed`?** Insufficient: fires only for the first
subscriber and has no unsubscribe counterpart in LiveKit JS 2.17.

### Federation

LiveKit data channels are room-scoped, so the protocol works unchanged for
federated DM calls: a single LiveKit room hosted by one instance with all
participants attached directly. The federation-aware `myIds` set
(`{currentUser.id, currentUser.homeUserId}`) is used for self-detection in
both viewer-tracking and message-mention matching, so a remote-instance
mention by `homeUserId` correctly triggers the message sound.

---

## Soundboard

User-supplied sounds, unlike every cue above: a member of a voice channel plays
one of the space's sounds and everyone in that channel hears it. The system
cues are local feedback and never cross the network; a soundboard play is a
server event.

Source files:
- Server: `routes/soundboard.ts` (list / create / update / delete),
  `ws/soundboard.ts` (`soundboard_play`), `utils/soundboard.ts` (row mapping,
  the instance cooldown), `utils/audioProbe.ts` (container and duration from the
  bytes)
- Shared: the `SOUNDBOARD_*` limits, `normalizeSoundboardName`,
  `isValidSoundboardEmoji` and the `SoundboardCooldown` token bucket in
  `packages/shared/src/types.ts`
- Client: `stores/soundboardStore.ts` (lists keyed by origin + space, the local
  cooldown mirror), `utils/soundboardPlayback.ts` (request, receive, gain,
  preload), `utils/soundboardFile.ts` (pre-upload checks, search filter),
  `components/voice/SoundboardGrid.tsx` (the grid, its states and the
  cooldown ring, shared by both surfaces), `components/voice/SoundboardPopover.tsx`
  (the grid as a popover, from `VoiceControlBar`),
  `components/voice/MobileVoiceMoreSheet.tsx` (the grid as a bottom sheet with
  touch-sized tiles, from the mobile call screen's "More" button),
  `components/voice/voiceExtras.ts` (when it is offered),
  `components/voice/SoundboardPreloader.tsx`,
  `components/modals/spaceSettingsPanels/SoundboardPanel.tsx` and
  `SoundEmojiButton.tsx` (management), `settingsPanels/VoicePanel.tsx`
  (listener volume and mute)

### Limits

| Limit | Value | Enforced |
|---|---|---|
| Sounds per space | 48 | server, inside the insert transaction; client hides the form at 48 |
| File size | 512 KiB | server on the stored file; client before the upload |
| Duration | 5 s (+100 ms slack for MP3/Opus encoder padding) | server from the bytes; client from the browser's decode |
| Formats | MP3 (MPEG-1/2/2.5 Layer I–III), Ogg Vorbis, Ogg Opus, WAV (PCM/float/A-law/µ-law), WebM with one audio track | server from the bytes; client by extension or type |
| Name | 1–32 characters after whitespace normalisation | server; client `maxLength` |
| Emoji | one Unicode emoji sequence or none | server (`isValidSoundboardEmoji`); client picks from emoji-mart |
| Per-sound volume | integer 0–100, default 100 | server |
| Plays | 3 back to back, then 1 every 2 s, per user per instance | server (`soundboardCooldown`); client mirrors it for feedback |

### How the duration is enforced

The server measures the stored file, never trusting the name, the uploader's
mimetype or the client's check. `probeAudio` (`utils/audioProbe.ts`) detects the
container from its signature and reads the length the container itself states,
with no decoder and no new dependency: WAV's data size over its byte rate, Ogg's
last granule position over the Vorbis sample rate or Opus's 48 kHz minus the
pre-skip, MP3 by walking and summing every frame (so VBR files and Xing headers
are measured, not read), WebM by the larger of the Info `Duration` and the last
block timestamp (MediaRecorder output has no `Duration`; the last block is within
one frame of the end). Where ffprobe is installed (it ships in the Docker image)
its upload-time measurement (`attachments.duration`) is compared too, and the
**longer** of the two is enforced, so a header that understates its length is
caught by ffprobe and a missing ffprobe does not open the limit. A file whose
length neither can establish is refused (`soundboard_duration_unknown`). Checked
against ffmpeg-encoded files: WAV, Ogg Vorbis and WebM match ffprobe to the
millisecond, Ogg Opus within 7 ms; MP3 measures about 60 ms longer than ffprobe
because the LAME info frame and padding are counted, which the 100 ms slack
covers. The stored file is renamed to the extension of the detected container,
because once its attachment row is gone the file is served by extension.

### Playing a sound

1. The player clicks a tile. `requestSoundboardPlay` spends one play from the
   local bucket for the channel's origin (refusing at once, with the countdown,
   when it is empty) and sends `soundboard_play { soundId }` over the WebSocket
   of the voice channel's own instance (`wsSend(..., getChannelOrigin(channel))`).
2. That instance's `handleSoundboardPlay` takes the room from its own voice-room
   registry, never from the client, checks the sound belongs to the room's
   space, that the sender still holds CONNECT and SPEAK there and is not
   space-muted or permission-muted, and then spends from the server bucket.
   A refusal goes back to the sender only, as `soundboard_play_refused { code,
   retryAfterMs? }`; with `soundboard_cooldown` the client adopts the server's
   wait.
3. It sends `soundboard_played { spaceId, channelId, userId, sound }` to each
   participant of the room, the player included. Nobody outside the room gets
   it. Nothing plays locally before this, so the player hears exactly what the
   channel hears, when it hears it.
4. Each client plays it only if it is connected (LiveKit) to that channel as
   that origin issued it (`isForCurrentVoiceChannel`), and not if the listener
   is deafened, by themselves or by a moderator.

**Output path.** `AudioManager.playUrlSound(url, gain)` decodes the file once
(cached by URL, 128 entries, least recently used evicted, concurrent loads
shared) and plays it through the same master bus as every cue above
(`masterBoost → masterCompressor → destination`), with the same 10 ms anti-pop
envelope, so it follows the output device chosen with `AudioContext.setSinkId`
(voice.md, "Audio Device Selection").

**Gain.** `soundboardGain(sound.volume, listener.soundboardVolume, listener.soundboardMuted)`:
the sound's own volume (0–100, set by its managers) times the listener's
soundboard volume (0–100), clamped so nothing boosts, and 0 when the listener
muted the soundboard. It is independent of `soundEffectVolume`, which stays the
system-cue volume.

**Preloading.** `SoundboardPreloader` (mounted next to `SoundController`) loads
the space's list and decodes every sound as soon as the user's LiveKit
connection to a space voice channel is up, so the first play needs no download;
`soundboard_sound_created` decodes a new sound of the current space as it
arrives, and `soundboard_sound_deleted` evicts the buffer. Lists are refetched
after a reconnect (`ready` clears the origin's cache), since edits made while
the socket was down never arrived.

### Settings

`voiceStore.soundboardVolume` (0–100, default 60) and
`voiceStore.soundboardMuted` (default false), both persisted, in Voice & Video
settings under "Soundboard". The popover tells a listener who muted the
soundboard that others still hear what they play.

### Management

Space Settings > Soundboard, shown with `MANAGE_SOUNDBOARD` (permissions.md).
Adding a sound: the file is checked in the browser (type, size, and duration
from `AudioManager.decodeFile`), previewed locally from the decoded buffer,
uploaded through the ordinary tus pipeline to the space's instance
(`transferStore.startUpload(file, { origin })`), and turned into a sound with
`POST /api/spaces/:id/soundboard`. Each stored sound has a local preview (heard
only by the person pressing it, at the edited volume), an emoji button, a name
saved on blur or Enter, a volume slider saved on release, and a two-step delete.
A popover with no sounds explains what sounds are and, to a manager looking at
that space, links to this tab.

### Default sounds

None ship. Every space starts empty and the empty state explains how to add
sounds. Seeding defaults would copy the same files into every space's upload
directory and onto every federated instance, and there is no licensed audio in
the repository for them; the system cues above are a different set with a
different purpose.

### Federation

A space's soundboard belongs to the space's home instance and never leaves it:
the rows, the files, the cooldown and the broadcast are all on that instance,
and there is no S2S relay. A federated member reaches it the way they reach the
space's channels: REST through `getApiForOrigin(space._instanceOrigin)`, the
upload through `transferStore.startUpload(file, { origin })` with that
instance's token, `soundboard_play` over that instance's WebSocket, and the file
from `getApiForOrigin(origin).uploads.url(filename)`. Every id involved (the
player, `createdBy`, the room's participants) is the id the user holds on that
instance, which is the identity its WebSocket authenticated, so no home id is
ever compared there. The client keys every cached list by origin and space id,
and accepts a `soundboard_played` only when the channel it names maps to the
origin whose socket delivered it.

---

## Settings

| Key | Type | Default | Storage |
|---|---|---|---|
| `voiceStore.soundEffectVolume` | number 0–200 | 100 | persisted |
| `voiceStore.messageSoundAllChannels` | boolean | false | persisted |
| `voiceStore.soundboardVolume` | number 0–100 | 60 | persisted |
| `voiceStore.soundboardMuted` | boolean | false | persisted |

UI lives in `VoicePanel.tsx` for both today.

> **Long-term placement note:** `messageSoundAllChannels` is conceptually a
> notifications preference, not a voice preference. It currently lives in the
> Voice settings panel because that's where `soundEffectVolume` already lives.
> When a Notifications settings panel is added, both this toggle and the
> SFX volume slider should move there.

---

## Out of Scope (no existing audio file)

The following events do not have an audio file in
`packages/web/public/sounds/` and are intentionally **not** wired. Adding any
of them is a future change that requires sourcing new audio:

- DM call accepted / connected (the moment ringing transitions to active)
- DM call missed / declined / ended-remotely
- Moderator move-to-channel / kick-from-voice (the LK disconnect already plays
  `disconnect.ogg` for forced disconnects)
- Friend request received / accepted
- Mention-everyone / @here (Axon doesn't currently parse these)
