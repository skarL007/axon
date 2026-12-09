# Voice, Video & Calls System

## Camera backgrounds

Voice settings offer no effect, background blur, neon city and quiet studio.
The device-local `axon-camera-effects` preference is applied through a lazy
`@livekit/track-processors` import in `voiceActions` before `setCameraEnabled`
publishes video. Each camera-start attempt gets a fresh processor. Effects
cannot be changed while the camera is on; switch it off first. Unsupported
browsers report a start failure instead of silently sending raw video.

Segmentation runs locally. MediaPipe 0.10.14 WASM and the version-1 Selfie
Segmenter model are served from `/camera-effects/`; sources and hashes are
recorded alongside them. These large optional assets are excluded from PWA
precache. The two SVG backgrounds ship under `/backgrounds/`.

Source files:
- Server: `routes/livekit.ts`, `ws/handler.ts`, `ws/events.ts`, `ws/watchParty.ts` (cinema mode)
- Client: `hooks/useLiveKit.ts`, `stores/voiceStore.ts`, `utils/voice.ts`, `utils/voiceActions.ts`, `utils/screenShare.ts`
- Shared: `packages/shared/src/constants.ts` (bitrate matrix, resolutions)
- Audio: `audio/AudioManager.ts`, `audio/SpeakingDetector.ts`

---

## Voice Channel Join Flow

1. Client sends `voice_join { channelId }` via WS
2. Server checks CONNECT permission, enforces one-room-per-user
3. Server loads voice restrictions from DB (space mute/deafen)
4. Server broadcasts `voice_state_update { action: 'join', channelElapsedSeconds }` to space. `channelElapsedSeconds` is the whole occupied duration computed by the server, so client/server clock skew cannot change the channel timer; the client advances it from receipt time on one shared, visibility-aware one-second beat. The duration survives participant joins and reconnect grace, and resets when the last participant leaves.
5. Client calls `POST /api/livekit/token { channelId }` → gets JWT + LiveKit URL
6. Client connects to LiveKit room with token

### Voice presence bootstrap on mid-session space join

A client learns who is sitting in a space's voice channels from the WS `ready`
payload at connect time. Joining a space *without reloading* therefore needs the
same bootstrap for the new space, or its voice channels render empty until a
refresh. The server pushes a scoped `space_voice_state` snapshot from
`ConnectionManager.addUserSpace` (the single join chokepoint), built by
`buildSpaceVoiceState(spaceId, userId)` — the same VIEW_CHANNEL-filtered helper
that feeds `ready`. The client applies it via `utils/voiceStateSync.applySpaceVoiceState`.
See `docs/systems/websocket.md` → "Mid-session space join" for the full rationale
(single ordered channel, no snapshot-vs-stream race).

### Microphone pre-arm (iOS user-gesture discipline)

`utils/voice.joinVoiceChannel` fires `AudioContext.resume()` and `AudioManager.setInputDevice(inputDeviceId)` (which ends in `getUserMedia({audio:…})`) **synchronously inside** the click handler, before the `connectFn(channelId)` call. iOS Safari only surfaces the microphone permission prompt when `getUserMedia` is invoked from inside an active user-gesture; the original flow only acquired the mic in `useLiveKit`'s `syncMic` effect, which fires AFTER `room.connect()` resolves (token fetch + WS handshake) — many awaits past the gesture window. iOS PWA standalone is especially strict and would silently never surface the prompt; the user would see "Waiting for others to join…" indefinitely until they locked/unlocked the device (which iOS treats as a fresh activation).

Pre-arm is fire-and-forget: the mic acquisition runs in parallel with the LiveKit handshake, and `AudioManager.inputSwitchChain`'s serialization guarantees `useLiveKit.syncMic`'s subsequent call short-circuits on the already-acquired `currentStream` (no double prompt, no second `getUserMedia`).

### Listener mode (`micPermissionDenied`)

When the user denies the prompt (or has previously denied at the OS level), the pre-arm's `setInputDevice` rejects with `NotAllowedError`. The `voiceStore.micPermissionDenied` flag is set to `true` and the LiveKit connect proceeds anyway — the user appears in the voice channel as a connected participant who can hear others but has no microphone publication. `useLiveKit.syncMic` checks the flag at the top of its body and skips the publish branch entirely.

The flag clears via:
- `requestMicPermission()` (in `utils/voice.ts`) — must be called from a user-gesture handler (button click). Clears `AudioManager.inputDenialError` cache, calls `setInputDevice` from a fresh activation. On success, sets `micPermissionDenied=false` and `useLiveKit.syncMic` re-fires (dep on `micPermissionDenied`) to publish the freshly acquired track.
- `voiceStore.leaveVoice()` / `handleForceDisconnect()` / `resetSession()` / `reset()` — flag resets so the next join attempts a fresh prompt.

UI affordances:
- **Mobile (`MobileVoiceFullScreen`):** banner below the header reads "Microphone access denied — You're listening only". A right-aligned "Allow microphone" button calls `requestMicPermission()`.
- **Desktop (`VoiceControlBar`):** *(Future)* — same listener-mode state needs a parity affordance. Desktop is unaffected by the iOS gesture-window bug in practice (browsers there prompt on `getUserMedia` regardless of activation state), but if a desktop user denies the prompt, the same flow applies.

`AudioManager.inputDenialError` caches the most recent `NotAllowedError`. Subsequent `setInputDevice` calls re-throw the cached error rather than firing a second `getUserMedia` — iOS otherwise would queue a second prompt that has lost its activation, leading to a silent hang. Cleared by `AudioManager.clearInputDenial()` (called from `joinVoiceChannel`'s pre-arm and from `requestMicPermission`).

**Token grants (space channels):**
- SPEAK → can publish MICROPHONE + CAMERA
- STREAM → can publish SCREEN_SHARE + SCREEN_SHARE_AUDIO
- Missing permission → grant excludes those sources

**Token grants (DM calls):** Always full (canSpeak=true, canStream=true)

**Identity format:** `{userId}:{username}`, TTL: 1 hour, Room: `{channelId}` or `dm-{dmChannelId}`

**Multi-tab:** Each user has one `voiceWs` binding. New tab → old socket gets `voice_disconnected { reason: 'displaced' }`

**Transient reconnects:** Closing the voice-owning WebSocket starts a 60-second
server grace period instead of immediately removing the participant. A
`voice_join` for a space session, or `voice_status` for a DM call (which has no
`voice_join` event), received from the replacement socket rebinds the existing
session without a leave/join broadcast. A status message alone cannot claim a
space voice session from an ordinary second tab. Explicit leave, moderator
disconnect, displacement, and rejected joins remain terminal and clean up
immediately — a join refused for the room the user is still holding ends that
session on the spot rather than letting it idle out the grace period.

On the client, a LiveKit disconnect is terminal only for `DUPLICATE_IDENTITY`,
`PARTICIPANT_REMOVED` and `ROOM_DELETED`. Every other reason keeps
`currentVoiceChannelId` so the session can be resumed, and surfaces a Retry
action (`VoiceControls` on desktop, `MobileVoiceMiniBar` on mobile). Because the
channel ID outlives the connection, `joinVoiceChannel` treats re-selecting the
current channel as a reconnect whenever `voiceConnectionStatus` is
`disconnected`, and as a no-op otherwise.

---

## DM Call State Machine

States: `ringing` → `active` → destroyed

| Event | Action | State |
|-------|--------|-------|
| `dm_call_start` | Room created, caller bound, 60s timeout starts | ringing |
| `dm_call_incoming` | Broadcast to DM members (excludes caller) | ringing |
| `dm_call_accept` | First accept: ringing→active. Late joins welcome (group DM) | active |
| `dm_call_reject` | Room destroyed, caller unbound | — |
| `dm_call_end` | All participants unbound, room destroyed | — |
| Timeout (60s) | Auto-cleanup if still ringing, broadcast `dm_call_ended` | — |

**Edge cases:**
- Starting new call cancels any other ringing calls by same caller
- Socket close during ringing → auto-cleanup
- Participants drop to 0 in active state → room destroyed

---

## Federated DM Calls

DM calls work across federated instances. The caller's instance hosts the LiveKit room; remote clients connect to it directly. Call signaling is relayed to ALL active federation peers via synchronous HTTP POST (not the outbox worker). This ensures calls ring on every instance where a participant is connected, even if the DM is local-only on the caller's instance.

### Universal Relay

All `dm_call_*` signaling events (`start`, `accept`, `reject`, `end`) are relayed to every active federation peer in parallel. Each `sendCallRelay` call has a 10-second HTTP timeout. This bypasses the outbox worker — call signaling is latency-sensitive.

**Auto-peering at send time.** If the target origin has no active peer record, `sendCallRelay` races an `ensurePeered` handshake against a 3 s deadline (`CALL_PEERING_TIMEOUT_MS`). On success the relay POSTs normally; on timeout it returns `peer_transient_failure` without aborting the background handshake, so a subsequent attempt typically succeeds. Typing (`sendTypingRelay`) passes `peeringTimeoutMs: 0` — the POST is skipped for non-active peers and a warm-up `ensurePeered` runs in the background.

**Call relay failure surface.** Every `dm_call_{start,accept,reject,end}` relay is failure-aware. On failure the originating server emits a `dm_call_undeliverable` event with a `phase` discriminator identifying which action failed. Client copy is phase-specific; state rollback depends on the phase.

| `phase` | `terminal` | Emitted when | Client action |
|---------|------------|--------------|---------------|
| `start` | true | No plausible recipient after targeted-peer fan-out; ring room destroyed. | Clear `outgoingCall`, disconnect LK, warning toast. |
| `start` | false | Some targeted peers failed but reachable recipients remain; ring continues. | Keep state; info toast. |
| `accept` | true | Acceptor's B→host relay failed; optimistic state is rolled back on B. | Clear `activeDmCall` + `incomingCall`, disconnect LK, warning toast. |
| `accept` | false | Host → peer fan-out of accept failed; local host call continues. | No state change; info toast. |
| `reject` | false | Rejector's relay to host failed OR host's fan-out after a local reject failed; state already cleared. | No state change; info toast. |
| `end` | false | Ender's relay to host failed OR host's fan-out after a local end failed; state already cleared. | No state change; info toast. |
| `host_unreachable` | true | A FederatedCallEntry's `federatedCallHost` peer transitions out of `active`, OR the 30s sentinel detects a non-active host for an existing entry. | Clear `activeDmCall` + `incomingCall`, disconnect LK, warning toast (*"Call ended — {label} became unreachable."*). |
| `no_recipient` | true | Remote returned 200 but had no reachable recipient (Path A: all members offline; Path B: zero participant matches). Caller fast-fails within the relay round-trip; ring room destroyed. | Clear `outgoingCall`, disconnect LK, warning toast (*"{peerLabel} couldn't ring anyone."*). Folds into multi-failure info copy when not the sole failure. |

**Accept-rollback semantics.** `handleDmCallAccept` Path 2 transitions the `FederatedCallEntry` to active and broadcasts `dm_call_accepted` optimistically so the acceptor's UI flips immediately. If the B→host relay fails, the server clears the entry, fans `dm_call_undeliverable { phase: 'accept', terminal: true }` out to all ringed users on B (via `sendToFederatedCallUsers`), and the client tears its call state back down.

**Reject / end are optimistic.** Local state is cleared before the relay is awaited because the user's intent is to terminate. If the relay fails, the originator receives an informational `dm_call_undeliverable { terminal: false }` so they know remote peers may briefly display stale state; no local rollback.

**Ring-timeout fan-out.** When the host's 60 s ringing timeout fires without an accept, `dm_call_end` is fanned out to all remote peers so stranded Path-A/B ringees on other instances exit their ring state instead of lingering. Registered via `connectionManager.setRingTimeoutFanoutHook` from the WS events module.

**Remaining edge.** When a non-host participant ends an active call and the relay to the host fails, the host's `activeDmCall` marker lingers until manual end — LK `ParticipantDisconnected` tears down the voice UI but does not clear the DM-call marker on the host side. This is the caller-side mirror of the remote-participant problem and is not covered by the Remote-Participant Host Unreachable Eviction mechanism above (which only reasons about FederatedCallEntry state). Tracked separately.

### Remote-Participant Host Unreachable Eviction

When a FederatedCallEntry's `federatedCallHost` becomes unreachable (peer status transitions to `unreachable`, `needs_attention`, `rejected`, or `revoked`), the entry owner evicts the stranded state and notifies its local ringed users with `dm_call_undeliverable { phase: 'host_unreachable', terminal: true }`. Two signals drive the eviction:

1. **Fast path (`onPeerDeactivated` hook):** every peer-status transition out of `active` invokes `ConnectionManager.evictFederatedCallsForHost(peerOrigin, ...)`. Call sites are listed in the `onPeerDeactivated` docstring (audit via `grep onPeerDeactivated(`).
2. **Backstop (30s sentinel):** `runFederatedCallSentinelTick` in `federationWorker.ts` iterates active entries, looks up each distinct `federatedCallHost`'s current peer status, and evicts non-active matches.

Typical eviction latency is ~90s (time for outbox traffic to fail the unreachable threshold + one sentinel tick). Worst case on an idle instance with no outbox traffic is ~15.5min (health-check cadence + sentinel).

Covers the ringing and active states on the remote-participant side. The caller-side mirror — host's own `activeDmCall` lingering when its LK room empties silently — is a separate, documented out-of-scope edge.

### Dual-Path Processing

When a peer instance receives a call relay, it uses one of two delivery paths:

| Path | Condition | Delivery |
|------|-----------|----------|
| **A** | DM exists on the receiving instance | Look up `dm_members` for the local `dmChannelId` and deliver to connected members |
| **B** | DM does not exist on the receiving instance | Match participants by `homeUserId + homeInstance` identity against connected WebSocket users |

Path B enables calls to ring for federated users even when no local DM channel has been created yet (e.g., first contact via a federated call).

### FederatedCallEntry

The in-memory call state (`FederatedCallEntry`) is keyed by `federatedId` (not `dmChannelId`):

- `dmChannelId` is **nullable** — null for Path B scenarios where no local DM channel exists
- `ringedUserIds` tracks all users who were notified of the incoming call, used for end-call cleanup
- `callerId`, `callerHomeUserId`, `callerHomeInstance` identify the caller across instances

### Late-Bind dmChannelId

When the relayed first message creates a local 1-on-1 copy (`findOrCreateOneOnOne`, then `lateBindFederatedCall` in `processCreateEvent`) during an active federated call (e.g., the first message arrives while a call is ringing), it binds the `dmChannelId` on the existing `FederatedCallEntry`. This transitions the call from Path B to Path A delivery without interrupting the call.

### Token Generation & Room Identity

**Token generation:** `generateFederatedCallToken(federatedId, homeUserId, displayName)` in `routes/livekit.ts` issues 5-minute tokens scoped to the `federatedId` room (not the local `dmChannelId`). Grants full DM permissions (mic, camera, screen share, subscribe, data channel).

**Token audience (`sendFederatedCallStart`, `ws/events.ts`).** These tokens are bearer credentials for the call room, so each `dm_call_start` relay is built per recipient and carries tokens **only for the DM members that recipient homes**. Consequences:

- A DM whose members are all local produces **no relay at all** — the function returns before any token is minted. Peers never learn that a purely local call happened.
- Only instances that home a DM member are contacted. An active peer with no party to the DM receives nothing.
- The caller's own token is never relayed (the caller joins via `POST /api/livekit/token`; both inbound paths in `routes/federation/events/calls.ts` skip the caller anyway), and no peer receives a token minted for a member homed on a different instance.
- On the receiving side, both Path A and Path B skip a local member for whom the host sent no token instead of dispatching a `dm_call_incoming` with an unusable token. A local member homed on a third instance — a client-federation connection — is rung by their own home instance, which is the one the host minted their token for.
- `participants` stays the complete roster: it is non-secret and Path B needs it for identity matching.

**LiveKit URL:** The relay sends `config.livekit.url` (e.g., `wss://nova.ddns.net/livekit`). Must be `wss://`, not `https://` — the LiveKit SDK requires a WebSocket URL.

**Token endpoint:** `POST /api/livekit/token` uses `federatedId` as the room name when the DM channel has a `federatedId` set, ensuring both instances join the same LiveKit room.

**Identity format:**
- Federated calls: `${homeUserId}:${displayName}` — stable across all instances
- Local calls: `${userId}:${username}` — unchanged

**Client identity resolution:** For federated calls, the client splits the LiveKit participant identity on `:` and matches `homeUserId` against the DM member list (which stores `homeUserId` for all members). This resolves the correct display name and avatar regardless of which instance the participant is on.

### Client-Side Call Routing

**`callOrigin`:** Set to the WS origin that delivered the `dm_call_incoming` event (the home instance), NOT the call host URL. Accept/reject/end route through this WS. The home instance's server finds the `FederatedCallEntry` and relays to the host via S2S HTTP. This is reliable regardless of whether the client has a multi-instance WS to the host.

**`handleAccept`:** Sets `activeDmCall` and clears `incomingCall` directly in the click handler — does not wait for the server's `dm_call_accepted` response (races with `connectFn`'s async AudioContext resume).

**Passive ready handler:** On page refresh/restart, the ready payload includes active calls but the client does NOT auto-connect to LiveKit. Users must re-accept. This prevents identity slot wars when the same user has multiple sessions.

**A DM call has no `currentVoiceChannelId` (space↔DM are mutually exclusive).** Entering a space channel clears `activeDmCall` (`setCurrentVoiceChannel`); entering a DM call must clear `currentVoiceChannelId`. The latter is done by `clearSpaceVoiceForDmCall()` (`utils/voice.ts`), invoked synchronously at the top of `connect()` when `isDm`. Without it, `VoiceChannel` renders the occupant list for `currentVoiceChannelId` from the **live LiveKit participants**, so a lingering space `currentVoiceChannelId` maps the DM call's participants onto the old space channel — the caller/acceptor appears to still be sitting in it. The server already drops the user from the space room (`dm_call_start` / `dm_call_accept` → `leaveCurrentRoom` → `broadcastRoomLeave`), so this is a client-state fix; it also optimistically removes self from the old channel's `voiceUsers` for an immediate sidebar update. Regression test: `utils/clearSpaceVoiceForDmCall.test.ts`.

**Caller connect guard.** In `dm_call_accepted`, the caller connects to the DM room gated on `wasOutgoingCall` (only the initiating session ever sets `outgoingCall`) — **not** on `!isLiveKitConnected`. A caller already sitting in a space voice channel is LiveKit-connected; gating on that would skip the DM connect and strand them in the space channel. `connect()` de-dupes an already-connected same room, so `wasOutgoingCall` alone is sufficient.

**DM-call teardown never disconnects a space connection (`teardownDmCall`).** The `dm_call_ended` / `dm_call_rejected` / terminal `dm_call_undeliverable` handlers all route through `teardownDmCall()` (`useWebSocket.ts`), which clears the call UI/federation state and tears down LiveKit **only when `currentVoiceChannelId` is null**. `disconnectFn()` tears down whatever room is active, and a space channel and a DM call are mutually exclusive (`setCurrentVoiceChannel` clears `activeDmCall`). The load-bearing case: when the **last** participant in a DM call joins a space voice channel, their post-connect `voice_join` empties the server-side DM room, so `broadcastRoomLeave` (`events.ts`) broadcasts `dm_call_ended` back to every DM member — including them. Without the guard, that echo would `disconnectFn()` the space room they just connected to, stranding the UI on "Connecting…" until a manual rejoin. The first participant to leave is unaffected (room still occupied → no `dm_call_ended`). Regression test: `hooks/teardownDmCall.test.ts`.

### SoundController Federation Awareness

The `SoundController` uses `isSelf(id)` which checks against BOTH `currentUser.id` (local snowflake) and `currentUser.homeUserId` (federated home ID). In federated calls, `updateParticipants` resolves identity to the local snowflake when `activeDmCall` is set, but reverts to raw `homeUserId` when it's cleared during disconnect. Both formats must be recognized as "self" to prevent phantom join/leave sounds.

**Disconnect teardown:** `roomRef` is set to `null` before calling `destroyRoom()`. This prevents `ParticipantDisconnected` events (fired during teardown) from triggering `updateParticipants`, which would cause `user_leave` sounds for departing participants alongside the disconnect sound.

**Sound effects.** The full system-sound inventory and trigger map lives in
`docs/systems/sounds.md`. This includes the `stream_watch` data-channel
protocol used for viewer detection (mirroring the existing `deafen`
data-channel ping receiver in `handleDataReceived`).

---

## Voice Moderation

Three independent muting mechanisms:

### 1. User Self-Mute/Deafen
- Client toggles in `voiceStore`
- Broadcasts via `voice_status` WS event
- If also space-muted, remains effectively muted

### 2. Space Mute/Deafen (moderator, persisted)
- Requires MUTE_MEMBERS / DEAFEN_MEMBERS permission
- Stored in `voice_restrictions` table (survives reconnect)
- In-memory: `spaceMutedUsers` / `spaceDeafenedUsers` sets (`"spaceId:userId"` keys)
- On voice_join: restrictions loaded from DB into memory
- Broadcasts `voice_space_muted` / `voice_space_deafened` to all space members

### 3. Permission Mute (automatic, ephemeral)
- Triggered when user loses SPEAK permission (role update)
- `checkVoicePermissions(spaceId)` re-evaluates all users in space voice
- NOT persisted — derived from role permissions on demand
- Broadcasts `voice_permission_muted`

**Effective state:** `effectiveMuted = isMuted || spaceMuted || permissionMuted`

### Move & Disconnect
- `voice_move`: Requires MOVE_MEMBERS. Same space only. Preserves voice status.
- `voice_disconnect`: Requires DISCONNECT_MEMBERS. Full teardown.
- Space mute/deafen, move and disconnect of another member also require outranking them in the role hierarchy (permissions.md, "Role hierarchy"); a refusal is a WS `error` with `code: 'role_hierarchy'`.

---

## Screen Sharing

### Resolution & Framerate Options
```
Standard resolutions: 540, 720, 1080, 1440, 2160 (+ 'native')
Standard framerates: 30, 45, 60, 75, 90, 120
Width map: 540→960, 720→1280, 1080→1920, 1440→2560, 2160→3840
```

### VP9 Bitrate Matrix (kbps)
```
       30    45    60    75    90    120
540:  1500  2000  2500  2800  3200  4000
720:  3000  3500  4000  4500  5000  6000
1080: 6000  7000  8000  9000  10000 12000
1440: 10000 12000 14000 16000 18000 22000
2160: 20000 24000 28000 32000 38000 45000
```

### Config Object
```typescript
ScreenShareConfig {
  height: number | 'native',       // Resolution or capture at display res
  fps: number,                     // 30-120
  mode: 'gaming' | 'text',         // Content hint and degradation priority
  customBitrateKbps: number | null, // Admin override (if allowed)
  shareAudio: boolean,              // System audio loopback (see Platform Support below)
  codec: 'vp9' | 'h264',            // Persisted codec preference
  refusedLoopbackChoice?: 'screen' | 'tab' // Browser share while the system loopback is refused; absent = 'tab'
}
```

### Build Pipeline (`buildScreenShareOptions()`)
1. Resolve bitrate from matrix (custom > override > default > native estimate)
2. Clamp to instance limits (minBitrateKbps, maxBitrateKbps)
3. Select the persisted codec: VP9 (default) or H.264
4. Configure a VP8 simulcast backup at reduced framerate/bitrate; room dynacast pauses it when no subscriber needs it
5. Content hint: `'detail'` (text) or `'motion'` (gaming)
6. Degradation preference: preserve resolution for text, balanced for gaming

### Native Mode
- Captures at display's full resolution
- Snaps to nearest known tier for bitrate lookup
- Scales proportionally: `baseKbps * (capturedPixels / knownPixels) * (fps / knownFps)`

### Codec and sender parameters
- H.264 uses an SDP profile override only during its publish negotiation; the
  hook is removed in `finally` so later camera or microphone negotiations are
  unaffected.
- Selecting H.264 does not guarantee hardware encoding. The negotiated codec
  and `encoderImplementation` reported by WebRTC stats are shown in the
  connection inspector. If Chromium reports the OpenH264 software fallback,
  the publisher also receives a localized warning. Requested publication state
  is tracked separately from the codec confirmed by outbound stats, so codec
  changes can be serialized without presenting the requested value as a
  negotiated result. Stats inspection retries briefly while the sender or
  encoder implementation is still unavailable.
- Sender parameters set the chosen bitrate ceiling and framerate with high
  priority. Application starts immediately, retries at bounded intervals until
  a real `RTCRtpSender` encoding is available, and always re-asserts the values
  at 5 seconds after Chromium's bandwidth estimate converges. The same bounded
  scheduler runs after LiveKit reconnects and screen-track restarts, where the
  sender may again be temporarily absent or expose a placeholder encoding.
  Capture constraints are applied once per scheduler run rather than on every
  sender retry. The non-standard
  `minBitrate` member was removed because Chromium discarded it during WebIDL
  dictionary conversion; it never enforced a bitrate floor.

### Instance-Level Limits (admin-configured)
- `allowedResolutions`, `allowedFramerates` (CSV in instance_settings)
- `maxResolution`, `maxFramerate`, `maxBitrateKbps`, `minBitrateKbps`
- `allowCustomBitrate` toggle
- `bitrateMatrixOverrides` (JSON sparse overrides)

**Whose limits apply.** The instance that issued the LiveKit token, not the user's home: its SFU carries the stream and its admin set the caps. `useLiveKit.connect` records that origin in `voiceStore.livekitHostOrigin` when it fetches the token (`getApiForOrigin(getChannelOrigin(channelId))`, for space channels and DM calls alike; `''` = home) and asks that instance for its document with `settingsStore.fetchStreamingLimitsFor(origin)` on every join. A token relayed through S2S for a federated DM call hosted elsewhere records `null`: the client holds no session there, so the defaults apply. `utils/streamHostLimits.ts` resolves the recorded origin: `getStreamHostLimits()` feeds `buildScreenShareOptions` and `resolveNativeOverdrive`, and `useStreamHostLimits()` feeds `StreamQualityControls`, `StreamTile`'s quality label and the live-settings effect in `useLiveKit`, whose dependencies include the limits so a document that arrives after the share started is applied to the running encoder. Home's document stays in `settingsStore.streamingLimits` (it also carries home's discovery flags); others live in `settingsStore.streamingLimitsByOrigin`. A failed refresh keeps the last document that host sent; an origin that never answered falls back to the defaults, never to home's document. `StreamHostSubtitle` shows "Limits set by <host>" under the Stream Settings title (popover and setup drawer) when the host is not home, and the custom-bitrate line names the host.

**Effective config, never written back.** `effectiveScreenShareConfig(config, limits)` (`utils/screenShare.ts`, pure) fits the saved config to the host's limits at use time: nearest allowed height (a disallowed `'native'` becomes the highest allowed height, and only-native allowed gives `'native'`), nearest allowed frame rate, and the custom bitrate dropped where not allowed or clamped to the range. An empty allowlist leaves its value alone. `buildScreenShareOptions`, `resolveNativeOverdrive`, the highlighted pills and the stream tile label all use it. Nothing writes the fitted values into `screenShareConfig`: the saved choice is the user's, so a strict host (or a stricter home policy) caps this stream without lowering the next one. Only a click in the controls saves.

**Enforcement is client-side only.** LiveKit's `VideoGrant` has no bitrate, resolution or frame-rate field, and the publish goes from the client straight to the SFU without passing the Axon server, so no instance can enforce these caps on a modified client. The host's server takes part only when it issues the token. Server-side enforcement would need a LiveKit feature, not a Axon protocol change.

### Start flow — `ScreenShareSetup` (stage, then publish)

Every screen share starts from one screen, `ScreenShareSetup` (mounted once in `App.tsx`, opened through `screenShareSetupStore`). The control-bar button, the keybind, the mobile call screen and "Change stream" on the local tile all open it; nothing calls capture directly.

The pipeline in `utils/screenShare.ts` is **stage → publish**:

| Step | Function | What happens |
|------|----------|--------------|
| Stage | `stageScreenCapture()` | `getDisplayMedia()` with constraints built from `screenShareConfig`. Returns a live but **unpublished** `MediaStream`, previewed in the setup screen. Browsers open their native prompt here, so it must run inside a click. |
| Tune | `applyStagedCaptureConfig(stream)` | Re-applies resolution/frame rate/content hint to the staged track when the config changes. Local only, no SFU renegotiation — the reason quality can be adjusted after picking. |
| Publish | `publishScreenShare(room, stream, { sourceId, pickerMode })` | `publishTrack()` for the video track (source `ScreenShare`; codec, `screenShareEncoding`, dynacast-managed VP8 simulcast backup) and, when System Audio is on at Start, the audio track if present (source `ScreenShareAudio`; high-quality stereo music preset). Audio captured while the toggle is now off is not published: it is stopped where the desktop app can capture it again, and set aside elsewhere. Sets `isScreenSharing`, retries sender parameters until the sender is ready, and re-asserts them after bandwidth estimation converges. |
| Cancel | `stopStagedCapture(stream)` | Stops the staged tracks. Closing the setup screen never sends a frame. |

The card is a fixed, near-viewport `glass-modal` surface (viewport width minus 6 rem, capped at `max-w-6xl`, 88 % of the app-scaled height) so the layout never jumps with its content. Where the app lists sources, a segmented control under the header switches **Screens / Windows** (with a window search field on the Windows tab). Browsers and system-picker mode have no such control: their picker decides, and the stage reports what came back instead. The source area is a **stage**: the app's thumbnail grid, or in browsers and system-picker mode an empty stage (monitor illustration, "Choose screen" button) that becomes the full-size live preview once staged.

**What was captured.** The ready bar's kind and name come *only* from a tile the app enumerated and the user clicked (`isScreen` → "Screen" / "Window", plus the source name). Nothing is read off the captured track: `MediaTrackSettings.displaySurface` looks like the right source for this and is not — Firefox omits it, and Electron on a Wayland portal session reports `window` for a whole monitor — and Firefox's `track.label` names a monitor after picking a window there. A confidently wrong label is worse than none, so browser and portal captures show the plain "Ready to go live" and let the live preview, which is the ground truth everywhere, speak for itself.

The quality panel is a **drawer** that slides in over the stage from the right with a scrim. It opens from the **Stream settings** button in the footer's action pill (icon + label, icon-only on phones, next to Cancel / Start) or from the footer summary line; its own close button, the scrim, and Escape (before the screen) close it. It starts collapsed on every open.

Source picking differs by platform, the rest of the screen is identical (drawer, summary + Cancel/Start in the footer):

- **Electron, current desktop:** the renderer lists sources up front via `getScreenSources()` (IPC `get-screen-sources`). Clicking a tile sends `preselectScreenSource(id, shareAudio)` (IPC `screen-share-preselect`) and then calls `getDisplayMedia()`; the main process's display-media handler answers from the preselection without prompting. Double-click on the staged tile starts.

  One source is staged on open without being asked, chosen by `pickAutoStageSource()` (`utils/screenShareSources.ts`): the source shared last time if it is still in the list, otherwise the machine's only screen, otherwise nothing. `voiceStore.lastScreenShareSourceId` is persisted and written on a successful **Start**, not on a pick, so a capture the user backed out of is not what comes up next time; a browser or portal capture has no id of ours and stores `null`. Screen ids (`screen:0:0`) survive a restart, window ids (`window:12345:0`) are session handles and stop matching, which is the fallback rather than a failure. A remembered window switches the grid to the Windows tab so the highlight sits where the preview does. Staging publishes nothing, so this costs the user only the preview being ready.
- **Electron, older desktop (no `getScreenSources`):** the "Choose" card calls `getDisplayMedia()`; the main process pushes its source list (`onScreenShareSources`) and the grid appears inline; a tile click answers the in-flight request with `selectScreenSource(id)`. Kept because the desktop app loads whatever web client its instance serves, so version skew in both directions is real.
- **Electron, system picker (`getScreenSharePickerMode()` → `'system'`, i.e. a Wayland session):** the compositor's screencast portal picks. Listing sources would open the portal on every open, so nothing is enumerated; the "Choose" card (hint: "Your system will ask…") calls `getDisplayMedia()`, the main process enumerates inside the request, the portal returns the single chosen screen or window, and main answers with it directly (no one-tile grid). The renderer sends `setScreenShareAudioPreference(shareAudio)` ahead of the request since no tile carries it. One source per share is inherent to the portal; there is no app-wide grant.
- **Browser:** the "Choose" card calls `getDisplayMedia()` and the browser's prompt does the picking. Chrome and Firefox show their "sharing" banner from this moment even though nothing is published until Start.

A `shareAudio` change after staging is honoured at Start where it can be: turned off, the staged audio is not published; turned on, the desktop app adds loopback audio right after Start when the capture came from a tile it listed in picker mode `'app'` (`canAddScreenShareAudioLater(selectedId, pickerMode)`). Only where that does not apply (browsers, system-picker and prompted desktop captures) does the screen show the re-pick note. `handleStart` passes the tile's id and the picker mode to `publishScreenShare` for that reason. Codec changes while live go through `republishScreenShare(room)`: the same `MediaStreamTrack` is unpublished and published again under the new options, so no re-capture and no second prompt. `handleScreenShareUnpublished` ignores the unpublish that this swap emits.

**Who broadcasts the stop.** `voice_status` is what carries `isScreenSharing` to clients that are not in the LiveKit room (`MobileSpacesScreen`, `MobileVoiceJoinSheet` read `wsStatus?.isScreenSharing`), so every stop has to emit it or a stale "sharing" indicator stays up. `stopScreenShare()` and `handleScreenShareUnpublished()` each call `broadcastVoiceStatus()` themselves rather than leaving it to their callers, which covers all four routes: the control-bar button, the stream-tile "Stop Streaming" item, `changeScreenShare()`, and the OS/browser stop bar arriving via `RoomEvent.LocalTrackUnpublished`. Callers must not repeat it.

Exactly one broadcast per stop. `unpublishTrack` emits `LocalTrackUnpublished` *synchronously*, so an explicit stop reaches `handleScreenShareUnpublished()` in the middle of `stopScreenShare()`; a `_stopping` flag makes the handler defer to the caller, the same way `_republishing` makes it ignore a codec swap. Unpublishing is per publication rather than per loop, so a throw on the video track cannot leave the screen-share audio published after `isScreenSharing` has already gone false. A republish whose fresh publish fails broadcasts too — the swap suppressed the handler and a publish that never landed emits no rollback event, so nothing else would. All three are pinned by `utils/screenShare.stopPaths.test.ts`.

`useLiveKit` also drops the local stream from the watched set on `LocalTrackUnpublished`, and that half honours `isScreenShareRepublishing()` as well, or a codec toggle makes your own tile flicker (only `LocalTrackPublished` puts it back).

**Viewers across a republish.** A viewer sees a republish as one publication removed and another added, the same shape as a share ending and a new one starting. Before it unpublishes, `republishScreenShare` sends `{ type: 'stream_republish' }` on the reliable data channel (wire format in `utils/streamWatchProtocol.ts`, listed with `stream_watch` in `docs/systems/sounds.md`). A send failure is logged and the swap goes ahead. The viewer side is `StreamRepublishTracker` (`utils/streamRepublish.ts`), one per room, held in `useLiveKit`'s `republishRef` and keyed by the sharer's LiveKit identity:

| Viewer event | Tracker | Effect |
|---|---|---|
| `stream_republish` received | `announced` (window starts) | none yet |
| `TrackUnpublished` (ScreenShare) while announced | `bridging` (window restarts) | the watch, stream volume and stream mute are kept; `updateParticipants` keeps `isScreenSharing` true for the sharer, so the tile stays and no `stream_ended` / `stream_started` cue fires |
| `TrackUnpublished` (ScreenShare) with no announcement | none | the share ends: unwatch, clear volume and mute, as before the message existed |
| another `stream_republish` while bridging (codec toggled again before the new track arrived) | stays `bridging`, window restarts, the further republish is remembered | none yet |
| `TrackPublished` (ScreenShare) while bridging | cleared, or back to `announced` when a further republish was remembered | subscribed when the viewer is watching; the `ScreenShareAudio` that follows is subscribed by the existing watch-state branch |
| `STREAM_REPUBLISH_WINDOW_MS` (15 s) passes while bridging | cleared | the share ends, with its `stream_ended` cue |
| the window passes while only announced, or a new publication arrives first | cleared | nothing |
| `ParticipantDisconnected` while bridging | cleared | the share ends |

The window is 15 s because livekit-client fails a publication the server has not accepted within 10 s. A republish that fails therefore leaves viewers with a stalled tile for up to 15 s before the share ends.

Only a removal that follows the announcement bridges, which keeps mixed versions safe. An older viewer does not recognise the message (it matches neither `stream_watch` nor `deafen`) and loses the stream as before. A newer viewer watching an older sharer never gets an announcement, so every removal ends the share. If the announcement arrives after the removal (the data channel and the signal channel are separate paths), the share has already ended and the late announcement lapses with its window. The viewer is not re-subscribed and no state is left stuck. The resume sends no `stream_watch` ping, so the viewer plays no cue of its own.

Stream state for a remote sharer is keyed by `resolveParticipantUserId(identity)`, the same function `updateParticipants` lists participants under and so the id `StreamTile` watches by. In a federated DM call it resolves the home id in the LiveKit identity to the DM member's local id. It reads the DM membership, not the participant list, because a sharer who leaves is dropped from that list by the first `TrackUnpublished` of the teardown, before the screen share's own removal and `ParticipantDisconnected` arrive.

`StreamQualityControls` is the shared quality panel (resolution, frame rate, content mode, codec, bitrate, system audio; it shows the effective config and saves only on click); `ScreenShareSetup` and `ScreenShareSettingsPopover` both render it.

### Control-bar entry point (`VoiceControlBar`, `VoiceControls`)

The screen-share button is the **only** control-bar entry to screen sharing and its settings; there is no separate "video quality" button. Its behaviour depends on `voiceStore.isScreenSharing`:

| State | Click |
|-------|-------|
| Not sharing | `handleScreenShareAction()` → `openScreenShareSetup()` → the setup screen above |
| Sharing | Toggles `ScreenShareSettingsPopover` anchored to the button, rendered with `onStopSharing` |

`ScreenShareSettingsPopover` takes an optional `onStopSharing` callback. When present it appends a full-width `bg-accent-rose` "Stop Sharing" button below the stats footer; the control bars pass it (they have no other stop control), while the local `StreamTile` context menu omits it because it already carries its own "Stop Streaming" item. Quality changes made from the popover apply mid-stream through the `screenShareConfig` effect in `useLiveKit` (constraints + overdrive re-applied; a codec change republishes).

Both control bars close the menu whenever `isScreenSharing` drops to `false`, so a share ended elsewhere (the OS "Stop sharing" bar, `handleScreenShareUnpublished`, the keybind) never leaves a stale popover anchored to the button. The popover's click-outside listener ignores `mousedown` on its own anchor; the anchor's click handler is the sole owner of the open/close toggle (`ConnectionInfoPopover` follows the same contract).

### System Audio Loopback (`shareAudio`)

The "System audio" toggle in the quality panel adds an audio track to the screen-share publication. `stageScreenCapture` calls `navigator.mediaDevices.getDisplayMedia` directly (not through LiveKit) with constraints from `buildCaptureConstraints`: unprocessed stereo audio (see [Audio Processing](#audio-processing)) when the toggle is on, `audio: false` when it is off. In Electron, the `setDisplayMediaRequestHandler` callback (`packages/desktop/src/main.ts`) returns `audio: 'loopback'` to opt into Chromium's system-audio loopback path.

The constraints no longer ask for `restrictOwnAudio`. Chromium maps it to process loopback that excludes the browser's own playback, and gates that path on Windows 11 (`IsWindowsProcessLoopbackCaptureSupported()`). On Windows 10 the constraint does nothing. In a browser it would also drop every tab's sound, not only the app's. Electron 43.4+ honors the constraint in the custom-handler path ([electron/electron#52427](https://github.com/electron/electron/issues/52427), [#52455](https://github.com/electron/electron/pull/52455), 43.4.0 backport [#52533](https://github.com/electron/electron/pull/52533)), so restoring it there alone would bring back own-audio exclusion on Windows 11 and macOS. Without it, a system-audio share also carries Axon's own playback, which includes remote voices.

**Loopback refused (Windows output in surround).** With the Windows default output set to 5.1/7.1, Chromium's endpoint loopback calls `IAudioClient::Initialize` for 2 channels without `AUTOCONVERTPCM`. That call fails with `0x88890008` (`AUDCLNT_E_UNSUPPORTED_FORMAT`), and `getDisplayMedia` rejects the whole request, video included, with `NotReadableError`. No constraint changes the requested channel count, so a page cannot fix this. Only a stereo default output or Windows 11 (format-agnostic process loopback) brings system audio back. `stageScreenCapture` steps down an audio scope instead of failing the share (`planBrowserCapture` / `fallbackAudioScope` in `utils/screenShare.ts`). The picker is never steered to Tabs on its own: when the loopback is refused, **the user chooses** on the setup screen (`ScreenShareConfig.refusedLoopbackChoice`, persisted with the rest of the config, default `tab` so nobody's earlier behaviour changes):

| Choice (loopback refused) | Scope | Request |
|---------------------------|-------|---------|
| none needed (stereo output) | `system` | audio + `systemAudio: 'include'`, picker open to every surface |
| `screen`: "Entire screen or window, no sound" | `none` | `audio: false`, no `displaySurface`; `shareAudio` stays on so a stereo output brings the sound back |
| `tab`: "One tab, with its sound" | `tab` | audio + `systemAudio: 'exclude'` + `video.displaySurface: 'browser'` (picker opens on the Tab pane) |

| Scope | Next scope on failure |
|-------|-----------------------|
| `system` | `NotReadableError` → `tab` or `none` per the choice: sets `screenShareAudioUnavailable`, keeps `shareAudio` on, toasts `audioLoopbackNotReadable`, reopens the picker the chosen way |
| `tab` | `NotReadableError` / `TypeError` / `OverconstrainedError` → `none`: turns `shareAudio` off, toasts `audioLoopbackFailed` |
| `none` | the error is rethrown |

A screen or window stays available in every case, only without sound; nothing is hidden by the picker hint. A browser that cannot return audio from `getDisplayMedia` at all is detected by capability, not user agent (`browserCanCaptureDisplayAudio()` in `utils/systemAudioLoopback.ts`: `getSupportedConstraints()` lists neither `suppressLocalAudioPlayback` nor `displaySurface`, as in Firefox and Safari; an unreadable answer counts as supported). There the System audio toggle in the quality panel is disabled with `audioUnsupportedBrowser`, the capture asks for no audio, and the setup tip says so instead of failing after the pick.

The refusal is predicted before any picker opens. `windowsDefaultOutputChannels()` (`utils/systemAudioLoopback.ts`) reads the Windows default output's channel count from a throwaway `AudioContext`'s `destination.maxChannelCount`. That works without a gesture or playback, and Edge 155 reports 8 for a 7.1 G933. `refreshSystemAudioVerdict()` runs when the setup opens and when a capture starts. Any count other than 2 marks the loopback as refused, and the setup screen shows the two-way choice above plus the way to full-screen sound (stereo output, or the desktop app), naming the count (`tabAudioTipSurround`). The persisted `screenShareAudioOutputChannels` holds the count each verdict was made on. A different count gets a fresh prediction, so switching the output to stereo turns System Audio back on by itself. The same count keeps the verdict, so a refusal seen on a stereo output and the "Try system audio again" override both stand. A runtime refusal records the count it happened on. The prediction runs on Windows only; on other platforms the verdict comes from runtime failures alone.

A cancelled picker always ends the attempt. The desktop app never steps down here: it rethrows, and `captureScreenShareWithoutAudio` handles its retry. While `screenShareAudioUnavailable` is set, `ScreenShareSetup` shows the choice (also under the staged preview when it came back without sound) with a "Try system audio again" button that clears the flag. A staged tab capture reads "Tab audio included". Only a capture that brought system audio back clears the flag: a live audio track on a surface other than `browser` (`capturedSystemAudio`). Persist version 16 turns `shareAudio` back on for browser users whose earlier fallback had switched it off.

**Desktop app: native loopback (Windows).** The desktop app does not depend on Chromium's loopback here. Windows builds ship `system-audio-loopback.exe` (`packages/desktop/native/win-loopback/SystemAudioLoopback.cs`, see desktop.md "Native System Audio"), which opens the same default output for loopback with `AUTOCONVERTPCM | SRC_DEFAULT_QUALITY`. The audio engine then downmixes a surround mix to stereo itself, and the format refusal above never happens. `utils/nativeSystemAudio.ts` turns the helper's PCM into a `MediaStreamTrack`: an `AudioWorkletNode` (`audio/nativeSystemAudioWorklet.js`, a ring buffer with a 30 ms prime and a 200 ms ceiling) plays into a `MediaStreamAudioDestinationNode`. Stopping the track stops the helper. If the helper exits on its own, the track ends and fires `ended`. `desktopAudioRoute(shareAudio)` (`utils/screenShare.ts`) picks where a desktop share's sound comes from:

| Route | When | What happens |
|-------|------|--------------|
| `loopback` | builds without the helper (`supportsNativeSystemAudio` absent), non-Windows, or a stereo default output | `preselectScreenSource(id, true)`; the main process answers `audio: 'loopback'` |
| `native` | the Windows default output is not stereo (`windowsDefaultOutputChannels()`), or Chromium's loopback already failed this session | `preselectScreenSource(id, false)`; `stageScreenCapture({ nativeAudio: true })` adds the native track to the picture-only capture |
| `none` | `shareAudio` off | picture only |

The other paths fall back the same way. When a `loopback` capture fails anyway, the setup's replan (`captureScreenShareWithoutAudio(id, { nativeAudio: true })`) adds the native track to the picture-only retry. The toggle stays on, no toast is shown, and later shares in the session go `native` directly. Turning audio on mid-stream (`acquireScreenShareAudio`) uses the native capture on the `native` route, and also after a failed loopback. A native capture that cannot start leaves the share video-only and reports it like a loopback that did not deliver. Like Chromium's loopback, the native capture includes the app's own playback (remote voices). The web client and the desktop build version independently: an older desktop build has no `supportsNativeSystemAudio` and keeps the loopback path, while an older web client never asks for the native capture.

**External audio routing.** A third-party audio router can replay call audio through a different process, outside Axon's own-audio exclusion. If viewers still hear themselves, check this route as well as the capture settings. On macOS with SoundSource, add Axon to **Settings → Audio → Excluded Applications** to bypass SoundSource processing of Axon; see the [SoundSource manual](https://rogueamoeba.com/support/manuals/soundsource/?page=settings). Own-audio exclusion does not guarantee removal of copies replayed by external audio routers.

| Platform | Mechanism | Notes |
|----------|-----------|-------|
| Browser (Chrome/Edge) | `getDisplayMedia` with the audio constraints below | Tab or system audio per the user's pick. System audio needs a stereo Windows output on Windows 10; otherwise the share steps down to tab audio (see above) |
| Electron / Windows | The app's own WASAPI loopback (`native` route) on a non-stereo output or after a refusal; Chromium's loopback otherwise | Desktop 1.7.1+. Works with 5.1/7.1 outputs on Windows 10. Older builds have Chromium's loopback only, which a surround output refuses |
| Electron / macOS 13+ | CoreAudio Tap (Catap) | Requires `NSAudioCaptureUsageDescription` (set by `packages/desktop/electron-builder.yml#mac.extendInfo`) |
| Electron / Linux | PulseAudio loopback | **Requires** the `PulseaudioLoopbackForScreenShare` Chromium feature flag — enabled at startup in `main.ts` for Linux. Works on PulseAudio and on PipeWire systems with the `pipewire-pulse` compat layer. PipeWire-only systems without pulse compat will fail. |

**What carries sound, by surface (shown in `ScreenShareSetup`).** Derived from
capabilities, not from the user agent (`utils/screenShareAudioSupport.ts`):
`browserCanCaptureDisplayAudio()` (the browser lists `suppressLocalAudioPlayback`),
the Windows output's channel count, a remembered loopback refusal, and whether
the desktop build carries the native helper.

| Surface | Browser with display audio | Browser without (Firefox, Safari) | Desktop app with the native helper | Desktop app without it |
|---|---|---|---|---|
| Tab | with sound | no sound | n/a (no tab list) | n/a |
| Whole screen | with sound; only with a stereo output on Windows | no sound | with sound, any output (6 or 8 channels are downmixed to stereo) | only with a stereo output |
| Window | only in the desktop app | only in the desktop app | with sound: the whole system mix, not that window alone | only with a stereo output |

A browser that records no screen audio at all says so before the picker opens
and points to the desktop app. On the desktop, a failure of the native capture
leaves the share going with the picture only: `attachNativeSystemAudio` returns
false, the setup turns the toggle off and shows the "could not start" warning;
the video track is never dropped.

**Is my sound arriving? (streamer side).** A published `SCREEN_SHARE_AUDIO`
track can still be silent at the source: a surround loopback recorded as zeros,
a muted tab, nothing playing. `useLocalScreenSignal` (mounted in
`GlobalAudioRenderer`) taps the local screen-audio track with an `AnalyserNode`
on the app's one `AudioContext` (`AudioManager`; nothing is connected to the
output), samples the peak every 250 ms and stores
`voiceStore.screenShareSignal` (`idle` / `capturing` / `signal` / `silent`,
plus the seconds of silence and the shared `displaySurface`). The thresholds
are named in `utils/screenShareSignal.ts`: `SIGNAL_PEAK_THRESHOLD` 0.001 and
`SIGNAL_SILENCE_MS` 8000 (8 s of continuous level below it). The nodes and the
timer are released when the track ends. `StreamQualityControls` shows "Stream
sound: arriving" or "No sound signal for N s" while the share audio is
published; `silenceReason` picks the explanation: a browser share of a screen
or window on an output with more than 2 channels says the browser cannot
record system sound in surround and offers "Share a tab with sound" (stops the
share, reopens the picker on Tabs with tab audio) and the desktop app;
anything else says nothing is playing or the tab is muted. A tab share is
never blamed on the output: tab audio worked on a measured 8-channel output.

**Viewer side.** A stream's audio is subscribed only while the viewer watches
it (`GlobalAudioRenderer`: `watchingStreams.has(userId)`), so the tile reads
`ParticipantInfo.hasScreenAudioPublication` (the publication, subscribed or
not). `streamAudioHint` gives `watch` ("This stream has sound - click to
watch", under the Watch button) or `soundOff` (the viewer muted the stream or
set it to 0: a one-click "turn on" on the tile that unmutes and restores 100
when the volume was 0). Nothing plays without that click.

**Changing the toggle mid-stream.** `syncScreenShareAudio(room)` (`utils/screenShare.ts`) makes the `ScreenShareAudio` publication follow `screenShareConfig.shareAudio`. The `screenShareConfig` effect in `useLiveKit` calls it first on every config change while sharing, on the same serialized chain as the other live updates. The video publication is never touched, so the stream does not restart. Its state is `voiceStore.screenShareAudio` (not persisted, null while not sharing):

| State | Meaning | Toggle on | Toggle off |
|-------|---------|-----------|------------|
| `published` | audio track on the publication | nothing to do | unpublish; on the desktop app the track is stopped → `acquirable`, elsewhere it is set aside → `held` |
| `held` | browser or portal capture withdrawn by the toggle: still captured, sent nowhere | publish the set-aside track → `published` | nothing to do |
| `acquirable` | nothing captured; desktop app, source listed by the app (picker mode `'app'`) | `acquiring`: `preselectScreenSource(sourceId, true)`, a second `getDisplayMedia` answered by the main process without a picker, its video track stopped at once, its loopback audio published → `published` | nothing to do |
| `acquiring` | that second capture is in flight, bounded by `SCREEN_SHARE_AUDIO_CAPTURE_TIMEOUT_MS` (10 s) | switch shows on, disabled, with "Adding system audio…" | a capture that lands after the toggle went off is stopped on the desktop app; one that lands after the share ended, or after the timeout, is stopped |
| `unavailable` | nothing captured and no silent way to add it | switch disabled, with "can only be added when a stream starts" | nothing to do |

The desktop app stops the track on "off" because it can capture loopback audio again without a prompt, so the OS capture indicator goes away; browsers grant audio only together with a capture's own prompt (`getDisplayMedia` has no audio-only form), so there the track is kept aside to make "on" possible again. System-picker (Wayland portal, or a session guessed to be one) and prompted (older desktop) captures would open the picker again, so those shares are `unavailable` when they have no audio. Turning audio off always works on every platform. While a share is live the switch shows what the share sends (`systemAudioSwitch()` in `StreamQualityControls.tsx`), not the preference, so a browser capture whose picker had audio unticked reads off. If adding audio fails or times out, the preference goes back to off and a toast says so.

**The audio ends with the share.** Every end of a share (`stopScreenShare`, `handleScreenShareUnpublished(room)`, a failed republish) goes through `endScreenShareAudio(room)`, which unpublishes and stops the `ScreenShareAudio` publication whatever captured it and stops a set-aside track. `handleScreenShareUnpublished` takes the room for this reason: when the video ends by itself (the shared window closes, a display is unplugged) livekit-client unpublishes only the ended video, and audio added mid-stream comes from a second capture that does not end with it. `LocalTrackUnpublished` for `ScreenShareAudio` that does not come from these paths (livekit-client unpublishing an audio track whose source ended) goes to `handleScreenShareAudioUnpublished()`, so the switch never reads on while nothing is sent.

Viewers: `TrackPublished` subscribes a `ScreenShareAudio` publication when the viewer is already watching that participant's stream (`watchingStreams`), since the watch click only subscribed what existed then. `TrackUnpublished` of the audio needs nothing special: `updateParticipants` drops `screenAudioTrack` and `GlobalAudioRenderer` stops playing it.

**Failure handling.** When loopback is not supported, Chromium rejects the entire `getDisplayMedia` request — the source-picker selection has already been consumed, so silently retrying without audio would re-prompt the picker. `stageScreenCapture` (`utils/screenShare.ts`) instead surfaces a warning toast directing the user to turn off system audio if their system does not support loopback. We do **not** auto-mutate the user's `shareAudio` preference.

---

### Soundboard button

`VoiceControlBar` shows a soundboard button in space voice channels (not in DM
calls) that opens `SoundboardPopover`, the grid of the channel's space's sounds.
Like the screen-share menu, an open popover pins the bar in fullscreen, and
switching or leaving the channel closes it. The grid is disabled with a note
while the user is space-muted, permission-muted or lacks SPEAK in the channel,
the same restrictions the server applies to `soundboard_play`. Signalling,
playback, cooldown and federation are in sounds.md ("Soundboard").

When the soundboard (and "Watch together") is offered is decided in one place,
`components/voice/voiceExtras.ts` (`useSoundboardAccess`, `useCanWatchTogether`),
which the mobile call screen reads too: there both sit behind the control row's
"More" button in `MobileVoiceMoreSheet` (mobile-ui.md, "Call extras").

## Mobile Voice Rendering

Mobile (`MobileVoiceFullScreen`) renders the **same** `VoiceGrid` component as desktop. There is no mobile-specific tile component — the rendering, attach/detach, adaptive-stream subscription, focused-publisher layout, and context menus all come from the shared `VoiceGrid` / `VoiceUser` / `StreamTile` pipeline. The only mobile-specific addition is auto-focus on the first live screen-share publication (so phone users don't have to discover tap-to-focus).

See `docs/systems/mobile-ui.md` → "MobileVoiceFullScreen" for the auto-focus state machine, control-bar wiring, and layout sizing.

**Why the shared component path matters.**

- Local camera preview: `VoiceUser` attaches the local participant's `videoTrack` to a `<video muted>`. Mobile gets the self-preview "for free".
- Remote cameras: `Track.attach(videoEl)` registers the element with LiveKit's `RemoteVideoTrack` adaptive-stream observer, so the SFU automatically picks the appropriate simulcast layer based on the painted tile size on the phone. No mobile-specific bitrate clamp is needed.
- Screen-share: `StreamTile` lazily subscribes via `setStreamSubscription` only after the user taps "Watch Stream" (or auto-focus does so on mobile, which currently still requires the user to tap the in-tile "Watch Stream" CTA — auto-focus only sets the focused publisher; it does not auto-subscribe to bandwidth-heavy screen-share tracks).
- Mute / deafen / speaking-ring overlays, watch/unwatch controls, local mute, volume sliders — identical between mobile and desktop.

**Screen-share button wiring on mobile.** `MobileVoiceFullScreen`'s screen-share button calls `handleScreenShareAction()` from `utils/voiceActions`, **not** `voiceStore.toggleScreenShare`. The store action only flips the `isScreenSharing` boolean and never captures anything. The canonical `handleScreenShareAction` is shared with desktop's `VoiceControlBar` and the keybind manager; idle it opens `ScreenShareSetup`, live it calls `stopScreenShare(room)`, which broadcasts the new voice status itself. iOS Safari does not support `getDisplayMedia` (the call rejects); this is a platform limitation. Android Chrome supports it and works.

---

## Voice Fullscreen

The fullscreen toggle in `VoiceControlBar` flips the `voiceFullscreen` flag in `uiStore`; an effect in `MainContent.tsx` enters/exits the browser's Fullscreen API on `voiceContainerRef`. A second effect listens to `fullscreenchange` and reflects the actual document fullscreen element back into the store, so pressing Esc or system-level fullscreen-exit keeps state in sync. `voiceChatOpen && !voiceFullscreen` hides the side chat panel while fullscreen is active.

**Fullscreen chrome:** the channel header and call controls are positioned over the video instead of reserving rows. Their overlay bands use `pointer-events: none`, and only the actual buttons opt back into hit testing, so transparent chrome never steals tile or Grid-button clicks. The header actions leave the top-right Grid corner clear.

Both overlays are revealed by **pointer movement** and hidden again after `POINTER_REVEAL_IDLE_MS` (2.5 s) of stillness, via `hooks/usePointerReveal`. `MainContent` owns that state — it holds `voiceContainerRef`, which is the element the pointer moves over — and passes it to `VoiceControlBar` as `revealed`.

This deliberately is **not** `group-hover/voice`, which is what it was until the idle behaviour was added. Hover is geometric: it asks whether the pointer is inside the box. Fullscreen makes `group/voice` the whole viewport, so hover is true wherever the pointer is, both overlays sat at `opacity-100` permanently, and the header band covered the top of the stream with no way to dismiss it short of moving the pointer out of the window. Idle is a question about time and needs a timer.

An overlay carrying `data-voice-chrome` (the `VOICE_CHROME_ATTR` export) holds the reveal open while the pointer rests on it, so stopping on a button to aim does not pull it away. Because the bands are `pointer-events: none`, this only ever matches through the buttons that opt back in — resting over the transparent part of a band still times out, which is correct. An open screen-share menu pins the control bar for the same reason, since its popover hangs off it.

The docked (non-fullscreen) layout keeps plain `group-hover/voice` and ignores `revealed`. There hover is the right model: the voice surface is a panel with sidebars beside it, so leaving it is something the pointer can actually do. Devices without hover or with any coarse pointer (including hybrid touch laptops) keep both overlays visible in either layout, and `focus-within` keeps them reachable by keyboard.

**Cross-browser API fallback.** iOS Safari (and iPadOS pre-16.4) does not implement the standard `Element.requestFullscreen()` on generic elements, so the enter-fullscreen effect probes for the API in this order:

1. `el.requestFullscreen()` — standard
2. `el.webkitRequestFullscreen()` — older WebKit (some iPads, older Safari)
3. Silent fall-through — pure iPhone Safari has neither API on a `<div>` (only `HTMLVideoElement.webkitEnterFullscreen()` works, which we cannot use for the multi-tile voice container)

When neither native API is available the effect returns without throwing; the `voiceFullscreen` flag still applies `h-screen` to `voiceContainerRef`, which acts as the in-page maximize fallback (chat panel hides, header fades, control bar stays). The exit path mirrors this with `document.exitFullscreen()` → `document.webkitExitFullscreen()` → no-op. Both paths are wrapped in try/catch so a Promise rejection (e.g. user cancels via Esc mid-transition) does not surface as an unhandled error. The `fullscreenchange` listener is registered for both `fullscreenchange` and `webkitfullscreenchange`. Before this fallback, calling the missing API directly threw `TypeError: requestFullscreen is not a function` on iPhone Safari, which surfaced as a full-screen error overlay when an iPhone user crossed the 768 px desktop breakpoint in landscape mode.

**Overlay portals:** While fullscreen is active the browser's Fullscreen API renders only descendants of `voiceContainerRef`. Every overlay reachable during a call (context menus on `StreamTile`/`VoiceUser`/`VoiceChannel`, tooltips on the control bar, `ConnectionInfoPopover`, `ScreenShareSettingsPopover`, `ConfirmDialog` invoked from voice context-menu actions, and `ScreenShareSetup`) portals through `usePortalContainer()` so it lands inside the fullscreen element. Adding new overlays that can be opened from inside the call must follow the same contract — see `docs/systems/design-system.md` Surface Material Tiers.

---

## Call Mini Window (always-on-top, outside the app)

The in-app picture-in-picture overlay (`PictureInPicture.tsx`) only shows the
call while the user browses another channel *inside* Axon. The call mini
window covers the other case: the user leaves the app (switches browser tab,
minimizes the desktop window, or closes it to the tray) and the call should
stay visible above everything else, the way messaging apps pop a call out.

**Mechanism.** `utils/callMiniWindow.ts` opens the window through one of two
backends:

- Browser: Document Picture-in-Picture,
  `documentPictureInPicture.requestWindow({ width: 320, height: 240 })`.
  Chromium only (Chrome/Edge 116+), secure context required.
- Desktop app: `window.open('about:blank', 'backspace-call-mini', 'popup')`,
  which `main.ts` lets through as a frameless, resizable, always-on-top
  BrowserWindow at the bottom-right of the current display (no navigation, no
  further popups). The build advertises it with
  `window.backspace.supportsCallMiniWindow`. Electron 43 exposes the Document
  PiP API, but the window it returns is never shown (0x0, hidden), so inside
  the desktop app only the popup backend counts; an older desktop build
  without the flag has no mini window at all.

Both give a same-origin `Window`. The controller copies every
`<style>`/`<link rel=stylesheet>` from `<head>` and the `<html>` attributes
(theme and interface-scale variables) into it, and mirrors later head
additions and `<html>` attribute changes while it is open. The view is
`CallMiniWindow.tsx`, a React portal into the window's `document.body`: it
runs in the main document's realm, reads the same stores, and drives the call
through the shared `voiceActions` (mute with space-mute guards, camera when
the user may speak, leave). Its header is the drag region of the frameless
desktop window (`-webkit-app-region: drag`, buttons `no-drag`). It shows the
same stream the overlay would (`selectPipStream`, exported from
`PictureInPicture.tsx`), else the talking or remote participant's avatar.
Remote audio is unchanged: it keeps playing from `GlobalAudioRenderer` in
the main document.

**Video while the main page is hidden.** With adaptive stream, LiveKit pauses
a remote video once the page that owns the track is hidden, unless one of the
track's elements reports `pictureInPicture`. It detects Document PiP windows
itself but not the desktop popup, so `attachToMiniWindow()` attaches the
track and, for remote tracks, also registers an `ElementInfo` (LiveKit's
public custom-render-target type) that is always in picture-in-picture and
sized after the element via a `ResizeObserver` from the window's own realm.

`isCallMiniWindowSupported()` gates the setting, the control-bar button and
the triggers; where neither backend exists the feature is absent, not
degraded.

**Triggers.** `requestWindow` needs user activation, so each trigger brings
its own:

| Trigger | Where | Activation |
|---------|-------|------------|
| `navigator.mediaSession` action `enterpictureinpicture` | Browser | Chromium fires it on a tab switch while the page captures mic or camera. The handler is registered only while in a call with the setting on, and cleared otherwise. |
| `backspace:window-hidden` DOM event | Desktop app | Dispatched by the main process on `minimize` and `hide` (close-to-tray) through `webContents.executeJavaScript(..., true)`, which carries a user gesture. |
| Control-bar button | Both | The click. Opens or closes the window. |

The desktop popup needs no activation; the gesture flag only matters to the
browser backend.

**Lifecycle.** The store records whether the window was opened `auto` or
`manual`. An automatic window folds away when the user returns
(`visibilitychange` to visible, `focus`, or the desktop app's
`backspace:window-shown` on `restore`/`show`); a manual one stays until the
user closes it. Either kind closes when the call ends and when the controller
unmounts. "Back to the app" navigates to the call, raises the main window
(`window.backspace.showWindow()` → `show-window` IPC, falling back to
`window.focus()` on older desktop builds) and closes the mini window. While it
is open, the in-app overlay hides so the call is not shown twice.

**Setting.** `voiceStore.miniWindowOnLeave` (persisted, default `true`),
"Pop the call out when you leave" in Settings → Voice → Floating Window. It
governs only the automatic triggers; the button always works.

## Cinema Mode (watch party and dark room)

Two parts: a **watch party**, where everyone in a space voice channel plays the
same video in their own player, kept in sync by the server; and **dark room**
("Sala escura"), a viewing mode for whatever holds the voice view's stage.

Source files:
- Shared: `packages/shared/src/watchParty.ts` (session type, url classifier, `liveWatchPartyPosition`, rates, bounds)
- Server: `ws/watchParty.ts` (`WatchPartyRegistry`, `handleWatchPartyEvent`, `authorizeWatchParty`, `sendWatchPartySnapshot`, `registerWatchPartyHooks`); `ws/handler.ts` (`onSpaceRoomClosed`, `sendToRoomParticipants`); `ws/events.ts` (dispatch, snapshot on `voice_join`)
- Client: `stores/watchPartyStore.ts`, `utils/watchPartySync.ts`, `utils/cinemaAudience.ts`, `utils/watchPartyCommands.ts`, `utils/youtubeIframeApi.ts`, `components/voice/cinema/*`, `stores/cinemaStore.ts`, `utils/cinemaReactions.ts`, `utils/cinemaReactionChannel.ts`, `hooks/useDarkRoomDocumentFlag.ts`

### Watch party: no screen capture

Nobody streams the video. Each client loads the source into its own player at
full quality and the server only holds the playback state. That keeps the SFU
out of it entirely (no bitrate, no encoder, no viewer limit) and is why only
sources every client can fetch itself are supported:

| Source | Player | Notes |
|---|---|---|
| YouTube (`watch?v=`, `youtu.be/`, `/shorts/`, `/embed/`, `/live/`, music and nocookie hosts) | Official IFrame Player API, framed from `www.youtube-nocookie.com` | Canonicalised to `https://www.youtube.com/watch?v=<id>`; a `t=`/`start=` offset becomes the starting position. Playlists and channels are refused (`watch_party_unsupported_youtube_url`). |
| Any other `http(s)` url | The browser's `<video>` | mp4 and webm everywhere; HLS (`.m3u8`) only where the browser plays it natively (Safari; no hls.js). A self-hosted Jellyfin library works through its direct stream urls (`/Videos/<id>/stream?static=true&api_key=…`). |

**Protected streaming services are refused.** Netflix, Max / HBO Max
(`max.com`, `hbomax.com`, `play.hbomax.com`), Disney+, Prime Video
(`primevideo.com`, and `amazon.*` under `/gp/video`, `/video` or `/prime-video`, optionally behind a `/-/<lang>` prefix; a `/dp/<asin>` title page cannot be told from a product page and is not refused), Globoplay
(`globoplay.globo.com`), Apple TV (`tv.apple.com`), Crunchyroll, Paramount+ and
Hulu protect their video with DRM and cannot play outside their own site.
`classifyWatchPartyUrl` (`packages/shared/src/watchParty.ts`) matches the host
(the domain or any subdomain; list in `WATCH_PARTY_PROTECTED_DOMAINS`) and
refuses with `protected_service`; the server answers
`watch_party_protected_service`. Nothing extracts, proxies or strips
protection. `WatchTogetherForm` explains it and offers what works: everyone
opens the title in their own account, or someone watching shares the **tab with
its sound** (button -> `openScreenShareSetup('tab-audio')`, which opens the
picker on Tabs with tab audio; the picture may arrive black because of the
protection). A browser that cannot capture display audio is told to use the
desktop app instead. YouTube and direct links are untouched.

**Never muted without a reason.** The stage shows a "Sound is off - turn on"
button while `playerMuted` (or volume 0) is the cause, which unmutes inside the
click so a player the browser kept silent may start its sound. When the
autoplay policy refuses `play()`, the existing "Click to join playback" overlay
covers the stage, and its hint says that both playback and sound wait for the
click. While the call lowers the film, a "Lowered while people talk" chip shows
(see Media Ducking).

The player's real state counts too: `CinemaPlayer.isMuted()` (`video.muted` or
volume 0; `player.isMuted()` for YouTube) is re-read on `volumechange` and on
every YouTube state change (`subscribeAudio`), so a player the browser or the
embed silenced on its own also shows the button. The button calls
`player.setVolume` inside the click, not through an effect. The lowered-volume
chip lives in an always-mounted `aria-live="polite"` region whose content
changes.

Both players run without their own controls (`controls: 0`, `disablekb: 1`;
no `controls` attribute) behind a click shield, so the only way to change what
the group sees is the watch party controls, and a viewer cannot drift by
clicking inside the frame. Volume and mute are each viewer's own (persisted in
`cinemaStore`); a `<video>` follows the call's output device through
`setSinkId`, the YouTube iframe plays on the system default. The url is shown
to everyone in the channel, so a Jellyfin `api_key` in it is shared with them;
on an `https:` page a plain `http:` media url is mixed content and the browser
may refuse it.

### Session state and its lifetime

The server is authoritative, per voice channel, in memory:

```ts
WatchPartySession {
  sessionId, channelId,
  source: { kind: 'youtube' | 'url', url, title? },
  startedBy,          // the starter's user id on the hosting instance
  isPlaying, positionSec, playbackRate,
  updatedAt,          // server epoch ms at which positionSec was true
}
```

`WatchPartyRegistry` (`ws/watchParty.ts`) replaces the session on every change
and never mutates one. `play`/`pause` take the client's position when given
(what the actor saw) and otherwise the live position; `setRate` first advances
the position at the old rate up to now so already-played time is not counted
at the new rate; `seek` keeps play/pause as it was. A new start replaces a
running session (the dialog says so). No persistence: `registerWatchPartyHooks`
(called at boot next to `registerCallRelayHooks`) subscribes to
`ConnectionManager.onSpaceRoomClosed`, which fires whenever a space room is
deleted for being empty (last leave, a move out, the reconnect grace running
out, a deleted channel) or destroyed, and the session goes with the room. A
server restart clears it like it clears voice occupancy.

### Who may see and steer it

`authorizeWatchParty(userId, channelId)` runs for every `watch_party_*` event:
the channel must exist (`channel_not_found`), the user must be in that space
voice room right now (`watch_party_not_in_channel`), and must still hold
CONNECT there, the check `voice_join` makes (`voice_connect_forbidden`).
`userId` is the socket's user on this instance, so a federated member is
checked under their local replicated id and no global id is ever compared.
Broadcasts go out with `sendToRoomParticipants`, which reaches only the room's
participants (unlike `sendToRoom`, which reaches the whole space). A
`watch_party_sync` from a non-participant is answered with nothing, not even a
refusal. Wire events: [websocket.md](websocket.md), "Watch Party".

Every `voice_join` (fresh join and re-registration after a reload or socket
handover) ends with a `watch_party_state` snapshot to the joining socket:
the running session, or `null`, which also drops a stale one on the client.

### Client sync

`watchPartyStore` holds one session, the one of the voice channel this client
sits in: events for any other channel, or for the same id from another
origin, are dropped, and a change of `currentVoiceChannelId` resets it.
Commands (`utils/watchPartyCommands.ts`) go to `getChannelOrigin(channelId)`
over the socket `voice_join` used. Play, pause, seek and rate are applied
optimistically and corrected by the broadcast within a round trip.

The player is driven from one place, `useWatchPartyPlayback`, every 500 ms and
at once on every session change:

1. **Server time.** Each `watch_party_state` carries `serverNow`. A sample
   `serverNow - localReceiveTime` equals the true clock offset minus the
   network delay, so delay only ever makes a sample smaller;
   `ClockOffsetEstimator` keeps the last 8 per origin and uses the largest.
2. **Target.** `watchPartyTarget`: `positionSec + (serverNow - updatedAt) / 1000 * rate`
   while playing (never backwards under residual skew), the stored position
   while paused, capped at the media duration once known (the server does not
   know it, so a session left playing ends on every client at the last frame).
3. **Correction.** `planPlaybackCorrection`: seek when drift exceeds
   `WATCH_PARTY_DRIFT_THRESHOLD_SEC` (1.5 s) while playing or 0.5 s while
   paused, but not within 2 s of the previous corrective seek (a buffering
   player reports a stale position); play/pause and rate always follow.

The user's own controls never touch the player directly (except starting
playback inside the click, for the autoplay policy); they send commands, and
the resulting session moves every player, the sender's included, so there is
no echo loop. When the browser refuses to start playback (`NotAllowedError`
for `<video>`, a YouTube player that does not reach PLAYING within 1.5 s) the
stage shows "Click to join playback", which starts it inside that gesture.
A tab returning to the foreground sends `watch_party_sync` for a fresh
snapshot and clock sample.

The stage lives in `VoiceGrid`: while a session exists and no tile is
focused, `WatchPartyStage` takes the stage with all participant tiles in the
members strip; focusing a tile from the strip swaps the stage to it (the
local player unmounts, so the party pauses for this viewer only) and a
"Back to the watch party" card in the strip returns; a new session clears
focus so it takes the stage. Leaving the voice view unmounts the player too;
coming back reloads it and the sync loop puts it at the live position. The
party is not shown in the desktop picture-in-picture window.

### Federation

Decision: **routed, not hidden.** A space channel homed on a remote instance
is steered on that instance's server, exactly like `voice_join`: the client
sends to `getChannelOrigin(channelId)`, the remote server authorizes the
user's replicated row there, and `startedBy`/`actorId` are that instance's ids.
The client resolves them with the channel-scoped helpers (`useChannelUser`,
`resolveChannelUser`, `isSelfInChannel`), never against the home user id. If
the hosting instance runs a version without watch parties it answers with a
generic `error` the client cannot attribute, so the start dialog waits
`WATCH_PARTY_START_TIMEOUT_MS` (6 s) and then says the server did not answer.
DM calls have no voice channel on a hosting instance, so the "Watch together"
button (and its row in the mobile "More" sheet; both read `useCanWatchTogether`)
is not shown there (dark room and reactions still work over a focused
screen share in a DM call). No S2S relay event exists: all participants of a
space channel are connected to the channel's own instance.

### Dark room ("Sala escura")

Active when the preference (`cinemaStore.darkRoom`, persisted under
`backspace-cinema`, switch in Appearance settings and on every stage) is on
**and** the voice view has a stage: `VoiceGrid` writes `cinemaStore.stage`
(`'watchParty'` for the party, `'stream'` for a focused screen share, `null`
otherwise, and on unmount). `useDarkRoomActive()` combines the two.

- `useDarkRoomDocumentFlag` (AppLayout) mirrors it onto `<html data-dark-room>`.
  Everything marked `.dark-room-recede` (the space and channel sidebars, the
  right panel, the voice chat panel, the members strip) dims and desaturates,
  and comes back under the pointer or focus.
- The stage gets `.cinema-frame` (ring plus ambient glow from `--accent-primary`)
  and the voice view behind it `.cinema-room` (dark vignette).
- The voice header (docked: recedes to 20 % in place; fullscreen: as before)
  and `VoiceControlBar` (`idleChrome`) hide after `CINEMA_REVEAL_IDLE_MS`
  (3 s) without pointer movement and come back on movement **or any key**
  (`usePointerReveal(…, revealOnKeys)`). The stage's own controls follow the
  same rule whether or not dark room is on, and stay up while paused, ended,
  failed or waiting for a click.
- `prefers-reduced-motion`: no glow breathing, no transitions, and reactions
  fade in place instead of rising.

### Audience strip (cameras beside the stage)

While there is a stage (watch party or focused screen share, dark room or
not), every participant whose camera is on is shown as a small live tile, a
"seat", in a filmstrip below the stage or to its right
(`CinemaAudienceStrip`, `components/voice/cinema/CinemaAudience.tsx`).

- **Who is seated** (`cinemaAudience`, `utils/cinemaAudience.ts`, pure and
  tested): camera on **and** a live video track attached here, the same test
  `deriveGridTiles` uses for a camera tile, so a negotiating or ended camera
  never shows as a black box. A remote camera the viewer opted out of
  ("Stop Watching Camera", `unwatchedCameras`) stays out; the local camera is
  shown as the viewer's own seat (mirrored). Everyone else is a count chip
  (`+N`, with "N people with the camera off" as its title).
- **When it is drawn** (`shouldShowCinemaAudience`): a stage exists, the
  viewer has not hidden it, and at least one camera is on; otherwise the stage
  keeps its full size.
- **No duplicate video.** A participant seated in the strip is left out of
  the members strip under the stage, so each camera track is attached to one
  element only. Camera-off participants and other screen shares stay in the
  members strip.
- **Bandwidth.** Seats attach the LiveKit track with `track.attach()`, like
  `VoiceUser`. The room is created with `adaptiveStream: true` and
  `dynacast: true`, so the SFU serves the simulcast layer that fits the painted
  size: a 4:3 seat about 84 px tall pulls the low layer, and a hidden strip
  pauses the track. `setVideoQuality` is deliberately not called: with adaptive
  stream on it would be overridden anyway.
- **Seat details.** The name shows on hover or focus (always on touch
  screens); a speaking participant's seat gets the `ring-status-online` ring
  that camera tiles use.
- **Dark room.** Seats dim to 45 % with the room, but return to full opacity
  while their participant speaks, and the whole strip does on hover or focus
  (per seat, since a parent's opacity would cap a speaking child).
- **Preferences.** Show/hide and bottom/right are buttons on every stage's
  controls, persisted with the other cinema preferences (`cinemaStore`:
  `audienceVisible`, default on; `audiencePosition`, default `bottom`).

### Floating reactions

Ephemeral, so they ride the LiveKit data channel like `deafen`,
`stream_watch` and `stream_republish` ([sounds.md](sounds.md), "Viewer
tracking"): `{ type: 'cinema_reaction', emoji }`, reliable. Room-scoped, so
they reach everyone in the call, in a space channel or a DM call, local or
federated host, and the server never sees them. The emoji must be one of
`CINEMA_REACTIONS` (eight); anything else is dropped so no peer can float text
over the video. Sending is limited to a burst of 5 then 2 per second; each
receiver applies a per-sender bucket (8, then 3 per second) and forgets it on
`ParticipantDisconnected`. A reaction is shown only while the receiver has a
stage, at most 40 on screen, each for 3.2 s. LiveKit does not echo data to its
sender, so the sender adds its own copy locally.

---

## Group Study (study mode in a call)

Study mode (`/study`, `components/study/`, `study/`) works alone and in a call.
In a call it is a group activity: the pomodoro belongs to the room, and every
study surface (the floating dock, the study page, the always-on-top window,
the call bar's study button and the HUD over the call stage) acts on it
through `study/studyRoomControl.ts`. Alone, the same actions drive your own
timer. Nothing about it is stored on the server.

**Data channel.** Two reliable, room-scoped messages, ignored by clients that
predate them:

- `study_status` (`study/studyChannel.ts`): what one person is doing (mode,
  phase, running/paused, ms left, subject, goal, today's focus, an away
  reason). Sent on every change and every 30 s, and when someone joins.
  Statuses older than 95 s count as gone. Off when the user turns "share my
  status" off (an idle status is sent instead).
- `study_room` (`study/studyRoom.ts`): the room session, one pomodoro the
  whole call shares: `rev`, `by` (who made the change), `state`
  (`running`/`paused`/`ended`), `phase`, `targetMs`, `remainingMs`, `round`
  and the session's own phase `lengths`. Times travel as ms remaining, so a
  peer's clock offset never shifts it.
- `study_radio` (`study/studyRadioSync.ts`, parsed in `studyChannel.ts`): the
  study radio the call shares: `rev`, `by`, `station`, `customVideoId` (an
  11-character YouTube id, required for `custom`), `playing`, and
  `positionSec` for a YouTube link (null for the live stations). What plays
  and whether it plays are the room's; volume and the dip while people talk
  stay each person's own. The stations are 24/7 live streams, so every player
  is already at the live edge; a link's player more than 2 s off the position
  received seeks to it. Every radio change goes through `changeRadio`, which
  in a call makes it the room's.

**Room session.** Anyone in the call can start, pause, resume, skip or end
it. Each change increments `rev` and names its author (`by`); a receiver
takes a message whose `rev` is higher than the one it holds, and breaks a tie
by the larger author identity, so concurrent clicks settle on one state
everywhere without a leader. Copies re-sent by others keep the author, so a
heartbeat never takes over a change. The radio follows the same rule. The
newest revision is kept after a session ends, so a late copy cannot revive it.
Phases advance on every client by the same rule (`advanceRoom`, from the
session's lengths), so only actions travel, never ticks, and everyone hears
the bell together. Whoever holds a session sends it when the participant set
changes (after a random 200–900 ms, so copies spread out) and every 30 s;
copies of the same revision change nothing. A pomodoro (or music) you bring
into a call becomes the room's unless the call's own arrives within 1.5 s. Leaving the call
forgets the session and leaves your own timer running from where it was.

**Your timer mirrors the room.** `StudyController` subscribes
`mirrorRoomToTimer` to the session: your timer runs the room's phase
(`studyStore.mirrorRoom`), so the session log, the chime, notifications,
mic-off-in-focus and the tab title all work as with your own pomodoro. Room
time from before you joined, or that pure-time mode held, is not logged as
yours. A phase that runs out (same revision, new phase or round) logs the
focus as completed and credits the current task; a skip does not.

**Over the call stage.** `StudyRoomHud` shows the session to everyone in the
call, next to the voice control bar (whose study button starts the session,
then pauses and resumes it). Each person picks its look and place
(`settings.hudStyle`: capsule, minimal, dial, bar or hidden;
`settings.hudPosition`: a top or bottom corner, or top centre), from the
call's view menu or the study settings; the time is the room's either way.
In fullscreen the HUD steps below the header while the header shows and back
up when it hides, so it is always in view and never covered. While the HUD
is on screen the floating dock keeps to the radio.

**Visible to the space.** While a timer runs and status sharing is on, the
client sets a `playing` activity ("Studying together · Focus", or "Studying ·
Focus" alone) through `activityStore.setStudyActivity`, sent first, ahead of
what the desktop app detected. The member list and the friends' activity
panel show it with the time since it began, to everyone in the space, not
only the call.

---

## Media Ducking

`GlobalAudioRenderer` decides when the call's media dips: while anyone talks
(your own voice too, unless "also when I talk" is off; people you muted
locally do not count), held for 700 ms after the last voice. It applies the
dip to shared-screen audio through a Web Audio gain node, and publishes the
same gain as `voiceStore.mediaDuck` for players whose volume is a number: the
watch-party player glides to it (`useRampedValue`, fast down, slow up). The
study radio dips to 30 % on its own switch. All of it is on by default
(`streamAttenuationEnabled`, strength 60 %).

**Floor.** Ducking never silences. `duckMultiplier` (`audio/streamDucking.ts`)
is clamped at `DUCK_FLOOR` (0.08, 8 % of the volume the user chose), so even a
strength of 100 % leaves the media audible; only the user's own act (mute,
volume 0, deafen) makes it silent. The watch-party player works in whole
percents and treats volume 0 as muted, so `duckedPlayerVolume` keeps any
non-zero user volume at 1 or more after the duck. Both paths read the same
`streamDuck` computed in `GlobalAudioRenderer`: shared-screen and shared-tab
audio through the `duckGain` stage of `useAudioTrackPlayer`, the watch party
through `mediaDuck`. The watch party shows a "Lowered while people talk" chip
while `mediaDuck < 1`; a shared stream shows the same cue on its tile
(`streamDuckingActive`).

---

## Audio Processing

| Feature | Default | User Control | Notes |
|---------|---------|-------------|-------|
| Echo Cancellation | on | yes | Stays on during screen share (Chrome AEC handles it) |
| Noise Suppression | overridden | — | Managed by RNNoise state |
| Auto Gain Control | on | yes | |
| RNNoise (ML) | on | yes | When enabled: browser NS forced off |

**Audio constraints applied to mic track:**
```typescript
{
  echoCancellation: userSetting,     // stays on during screen share
  noiseSuppression: rnnoiseEnabled ? false : userSetting,
  autoGainControl: userSetting,
}
```

**Screen share audio (when enabled):**
```typescript
{
  echoCancellation: false,   // a bare `audio: true` turns the voice pipeline on: Edge 155
                             // returns tab audio mono, processed and ~35% quieter
  noiseSuppression: false,
  autoGainControl: false,
  channelCount: 2             // Stereo
}
```

Capture was already unprocessed stereo. LiveKit infers stereo from
`channelCount: 2` and disables DTX and RED for stereo tracks; the explicit
`forceStereo: true`, `dtx: false`, and `red: false` publication options preserve
that behavior visibly. The functional change is the preset upgrade from
`AudioPresets.music` (48 kbps) to `AudioPresets.musicHighQualityStereo`
(128 kbps), approximately 80 kbps more for a screen share carrying audio.

**Persistence:** `voiceStore` with Zustand localStorage. Keys: `echoCancellation`, `autoGainControl`, `rnnoiseEnabled`, `screenShareConfig`.

**Diagnostics polling:** `VoiceGrid` owns one `useTrackStats` poller for all
visible/observed stream tiles. The poll interval is 2 s (raised from 1 s when
the poller became shared), so the connection inspector refreshes at that rate
and the health debounce below spans roughly six seconds of degradation. Tiles consume the shared snapshot and apply the
three-bad-sample / five-stable-second debounce independently, avoiding a full
PeerConnection scan per tile. The connection inspector may start one additional
poller only while it is open. Publisher CPU attribution is available on the
publisher from outbound stats; viewers receive the publisher's LiveKit
connection-quality signal but cannot infer a remote encoder's CPU limitation.

**Camera preset:** 1280x720, 2Mbps, 30fps, H.264

### Capture lifecycle on leave — `AudioManager.releaseInputStream()`

The published mic track is a *clone* of `AudioManager`'s `MediaStreamAudioDestinationNode` output, so `Room.disconnect()` stops that clone but never the upstream `getUserMedia` capture (`AudioManager.currentStream`) that feeds the Web Audio graph. Without an explicit release, the browser tab and OS keep the microphone flagged in-use after the user leaves the call.

`AudioManager.releaseInputStream()` closes that gap: it disconnects `inputSource`, detaches each capture track's `onended` handler and `.stop()`s it, nulls `currentStream`, resets `currentInputDeviceId` to `'default'`, and bumps `streamGeneration` so the next join re-acquires instead of short-circuiting. The `AudioContext` and master bus are left intact so sound effects keep working.

`useLiveKit` calls it on explicit leave, a terminal `RoomEvent.Disconnected` from the current room (including an unspecified reason), a failed connection, and hook unmount. Leave and unmount release even before a room exists, covering the pre-arm/token-fetch interval. Explicit leave releases **before** awaiting SDK teardown, and late teardown cannot clear a newer connection's state.

Channel switches detach the old room reference before calling `room.disconnect()` and deliberately **keep capture warm** for the immediate rejoin. Old room events are ignored; releasing there would defeat the `joinVoiceChannel` mic pre-arm and risk the iOS gesture-window hang. Temporary reconnecting events do not release capture.

A separate input-release generation invalidates acquisitions queued or in flight before leave. Queued jobs are skipped; a late `getUserMedia` result is stopped immediately rather than attached to the graph. A stale denial is not cached for the next call. The browser permission prompt itself cannot be cancelled. New requests after release remain valid and reuse the existing serialized acquisition chain. The mic synchronization effect checks room identity and cleanup after awaits so an abandoned effect cannot reacquire or republish after leaving.

---

## Audio Device Selection (Microphone & Speakers)

Users pick mic and speaker devices in two surfaces:
1. **User Settings → Voice & Video** (`AudioInputSection.tsx`, `AudioOutputSection.tsx`) — full picker with input volume, live level meter, output volume, and a "Play test sound" button.
2. **Bottom-left UserArea quick popups** (`ChannelSidebar.tsx UserAreaPanel`) — opened by the caret buttons next to mute (input picker) and deafen (output picker). Same picker UX, more compact.

Both surfaces are backed by the shared `useAudioDevices()` hook. The store fields `inputDeviceId` and `outputDeviceId` (both `string`, default `'default'`) are persisted in `voiceStore`.

### `useAudioDevices()` hook (canonical enumeration)
- Mirrors `VideoSection.tsx`'s permission/enumeration/devicechange pattern.
- Mount-time probe: `navigator.permissions.query({ name: 'microphone' })`. **Never auto-fires `getUserMedia`** — that requires an explicit user gesture via the returned `requestPermission()`.
- States: `unknown` → `granted` | `prompt` | `denied`. Lists are populated only in `granted`.
- Refreshes both `inputs` and `outputs` on every `devicechange` event.
- Output devices are gated behind microphone permission (no separate output permission exists in browsers).
- Returns `inputLabels` / `outputLabels` maps with disambiguation suffixes for duplicate names (e.g. `"USB Audio (1)"`, `"USB Audio (2)"`).

### Output routing — `AudioContext.setSinkId`
All audio (remote voice, screen-share audio, sound effects, soundboard sounds) flows through `AudioManager`'s master bus → `AudioContext.destination`. Output device switching is therefore done via `AudioContext.setSinkId(deviceId)`, NOT via LiveKit's `switchActiveDevice('audiooutput')` (which targets `<audio>` elements that are killed by `AppLayout`'s MutationObserver). Safari < 17 lacks `setSinkId` on AudioContext — `AudioOutputSection` detects this (once a real context exists) and falls back to OS default with an explanatory note.

**Mobile platforms with no per-element output routing (iOS Safari):** `AudioOutputSection` feature-detects `'setSinkId' in HTMLMediaElement.prototype` at module load (cached). When false, the entire section is hidden — no header, no fallback copy. iOS users adjust audio routing via OS controls (Bluetooth menu, Control Center) and do not expect per-app output selection. Android Chrome ≥ 110 supports `setSinkId` and renders the picker normally. The detection runs before any hooks via an outer wrapper (`AudioOutputSection` → early-return-`null` → `AudioOutputSectionInner`) so the inner component's hook order remains stable.

### Touch-close on device pickers
The Audio Input, Audio Output, and Video device dropdowns (`AudioInputSection.tsx`, `AudioOutputSection.tsx`, `VideoSection.tsx`) all listen for both `mousedown` AND `touchstart` (`{ passive: true }`) when implementing click-outside-to-close. iOS Safari does not synthesize `mousedown` reliably from a single tap; without the `touchstart` listener, mobile users would have to tap twice to dismiss an open popover.

### Input pipeline — republish, never `switchActiveDevice`
Input device changes flow through `AudioManager.setInputDevice(deviceId)` (serialized chain). The `useLiveKit syncMic` effect detects the bumped stream generation and unpublishes/republishes via `getFreshTrack()`. This asymmetry vs. the camera (which uses `room.switchActiveDevice('videoinput', …)`) is intentional and documented under "Architectural asymmetry" below — the published mic track is the output of a Web Audio graph (RNNoise, gain, AEC), not a raw `getUserMedia` track.

### Hot-plug seamlessness
The global `devicechange` handler in `AppLayout.tsx` does four things on every event:
1. **Prune** persisted IDs that no longer exist (`pruneStaleDevices`).
2. **Re-acquire** the live mic stream when `inputDeviceId === 'default'` AND `AudioManager.hasActiveStream()`. Chromium does NOT migrate an existing `getUserMedia` track to the new OS-default — calling `setInputDevice('default')` triggers a fresh `getUserMedia` which picks up the new default; `syncMic` then republishes.
3. **Re-apply** `setSinkId('')` when `outputDeviceId === 'default'`, for the analogous reason.
4. **Toast** on a *new* `audioinput` group appearing (debounced 1s, deduped by `groupId` for 30s). Removals do not toast — the user already knows they unplugged it. Toast is informational ("AirPods Pro detected — choose it in Voice settings to switch") — never auto-switches; auto-switch would be a privacy/UX regression for users who deliberately keep a non-default device selected.

### Mic-track-loss recovery
The published mic track is a *clone* of `AudioManager`'s `MediaStreamAudioDestinationNode` output (see `getFreshTrack()`), and a destination-node track does not end on upstream loss — it just outputs silence. So the published track's `onended` is the wrong signal. Instead, `AudioManager` installs `onended` on every track of the upstream `getUserMedia` stream and exposes a subscription API:

- `AudioManager.onInputTrackEnded(cb)` — subscribers receive a `'unplug' | 'revoke' | 'unknown'` reason hint and probe `getUserMedia` themselves to classify.
- Deliberate replacements (`setInputDevice`, `setRnnoiseEnabled`, `setVoiceProcessing` re-init) detach the per-track listener BEFORE calling `.stop()` and null `currentStream` immediately, so subscribers are never notified for non-loss events. A surviving listener (e.g. attached by a future external caller) bails via the `currentStream !== capturedStream` identity check.

`useLiveKit` subscribes to this signal whenever a room is connected, captures `subscriberRoom = roomRef.current`, and on emission:
1. Bail if the room has been replaced.
2. Probe `getUserMedia({audio:{deviceId}})` to classify:
   - Probe succeeds → `setInputDevice(deviceId)` to re-acquire AND call `republishMicrophone(subscriberRoom, lastMicGenRef)` directly (the syncMic dep array does not include `streamGeneration`, so we cannot rely on it to re-fire).
   - `NotAllowedError` → `"Microphone permission was revoked"` (warning toast).
   - `NotFoundError` with non-default device → set store to `'default'` and toast `"Microphone disconnected — switched to system default"`. The store change triggers `syncMic`, which re-acquires + republishes via the shared helper.
   - `NotFoundError` on default → `"Microphone disconnected"`.
   - Other → `"Microphone could not be restored"`.

`republishMicrophone` is a module-level helper extracted from `syncMic` so both the normal device-change path and the recovery path share the staleness-check / unpublish / `getFreshTrack` / publish flow.

### Privacy gate — never auto-fire `getUserMedia`
The `useAudioDevices` hook only calls `getUserMedia` from the explicit `requestPermission()` action. The previous `ChannelSidebar.UserAreaPanel.loadDevices` implementation fired `getUserMedia({audio:true})` on every panel open as long as no `AudioContext` existed — which flashed the mic indicator even when permission had been previously granted in another session. That probe has been removed.

### Resolved-default hint
When `inputDeviceId === 'default'` and a stream is active, `AudioInputSection` shows a `Currently using: <label>` subline by reading `AudioManager.getCurrentInputDeviceId()` and looking up the label in `inputLabels`. This makes the "default → which device?" indirection visible to the user.

---

## Camera Device Selection

Users pick a camera in **User Settings → Voice & Video → Video**. Selection is persisted in `voiceStore.cameraDeviceId` (`string | null`; `null` = "let LiveKit/browser auto-pick on next fresh enable").

### Store field
- `cameraDeviceId: string | null` — persisted via `partialize`. No persist-version bump was needed when it was added: the existing merge `{ ...currentState, ...persistedState }` hydrates absent keys from `initialState` automatically.
- Sister action: `pruneStaleDevices()` — sweeps mic, speaker, and camera persisted IDs, resetting any that aren't present in `enumerateDevices()`. Skips a kind whose enumerated set has no non-empty deviceIds (Firefox/Safari pre-permission obscures IDs and we cannot distinguish stale from obscured). Called from `AppLayout` mount and on every `devicechange` event.

### Camera enable path (canonical)
`utils/voiceActions.handleCameraAction()` is the **sole** camera-toggle path — voice-bar button, mobile button, and keybind all call it. It applies `CAMERA_PRESET` (720p30 H.264) and injects `cameraDeviceId` into `VideoCaptureOptions.deviceId` when non-null.

### Hot-swap mid-call
`useLiveKit`'s `syncCamera` effect watches `cameraDeviceId`, `isCameraOn`, `isConnected`. When the published track's actual `getSettings().deviceId` differs from the store target (and target is non-null), it calls `room.switchActiveDevice('videoinput', targetId)` — an in-place source swap, no re-publish. Failure path: try to restore the previous deviceId in store (if its track is still live), else disable the camera entirely; toast `"Could not switch camera"`. The `null` ("Auto") target is intentionally a no-op: no force-switch of an already-live publication.

`isConnected` here is strictly `state === ConnectionState.Connected` (`useLiveKit.ts`). Do **not** broaden it to include `Reconnecting` without revisiting the effect — `switchActiveDevice` against a reconnecting room would fail.

### Track-end detection
On `RoomEvent.LocalTrackPublished` for the camera, the underlying `MediaStreamTrack` gets an `onended` listener. When it fires:
1. If `consumeIntentionalCameraOff()` returns true (user clicked the camera off; flag was set in `handleCameraAction`'s disable branch), bail — no probe, no toast.
2. Else re-probe `getUserMedia({video:{deviceId}})` to distinguish causes: `NotAllowedError` → `"Camera permission was revoked"` (macOS Privacy revoke); `NotFoundError` → `"Camera disconnected"` (unplug); other → `"Camera unavailable"`.
3. Tear down camera state via the unified path: `markIntentionalCameraOff()` → `setCameraEnabled(false)` → `isCameraOn = false` → `broadcastVoiceStatus()` → toast.

The `_intentionalCameraOff` module-level flag in `voiceActions.ts` is the gate. Producers: `handleCameraAction` disable branch, `syncCamera` rollback, the track-end handler's own teardown. Consumer: the track-end handler.

### Two-mode preview (in `VideoSection.tsx`)
| Mode | Triggered when | Source |
|---|---|---|
| In-call | An LK camera publication exists | Attach the LK `MediaStreamTrack` to the preview `<video>` |
| Pre-call | No room or no publication | Open a `getUserMedia({ video: { deviceId } })` stream for the selected device |

Mode is reactive on `isCameraOn` changes. Pre-call streams stop on tab hide (`visibilitychange`), modal close, panel switch, and component unmount; in-call attaches detach the same way but the LK track keeps running.

**Privacy: dormant-by-default.** The pre-call mode never auto-starts. On section mount, `navigator.permissions.query({ name: 'camera' as PermissionName })` reports the permission state without firing the camera. The preview tile is dormant (placeholder + "Click to test camera" overlay) until the user explicitly clicks it, or until the prompt-state CTA button triggers `getUserMedia` (which both grants permission and opens preview in one step). Rationale: macOS holds the camera LED on for ~2s after release, so any incidental `getUserMedia` call (probe, transient mount) flashes the LED — a privacy/UX defect. The only entry points to `getUserMedia` are explicit user gestures: dormant-tile click, prompt CTA, "Try again" in the denied banner, and dropdown change while preview is already running.

### Mobile pre-join preview (in `MobileVoiceJoinSheet.tsx`)
The mobile bottom-sheet voice-join flow exposes the same dormant-by-default camera preview pattern as `VideoSection`'s pre-call mode. When the user taps a voice channel on `MobileSpacesScreen`, the join sheet opens with a 16:9 preview tile. The tile starts dormant ("Tap to preview camera") — never auto-fires `getUserMedia`. Tapping the tile, the prompt-state CTA, or "Try again" after a denial calls `getUserMedia({ video: { deviceId: ... } })` with the user's persisted `cameraDeviceId` from `voiceStore`.

Lifecycle is hard-bound to the sheet:
- **Arm:** explicit user tap inside the sheet (any of the entry-point buttons).
- **Disarm:** sheet close (any path: backdrop tap, close button, channel switch, Join Voice tap which transitions to the in-call flow). The single source of truth for "camera off when sheet closes" is the cleanup effect on the component's unmount — the parent (`MobileSpacesScreen`) removes the sheet, the cleanup runs `stopPreview()`, and tracks are stopped + `srcObject` cleared.
- **Tab-hide:** matches `VideoSection` — release on `visibilitychange === 'hidden'`, no auto-resume; user must re-tap.
- **Camera switch:** when multiple cameras are present, a picker overlay in the bottom-left of the tile lets the user swap. The picker is gated on `permState === 'granted' && cameraDevices.length > 1` so it doesn't appear for single-camera devices. Switching cameras while preview is running re-opens `getUserMedia` for the new `deviceId`; `cameraDeviceId` is shared with `voiceStore` so the selection persists into the call.
  - **Picker popup is portaled to `document.body`.** The trigger button sits inside the `aspect-video overflow-hidden` preview tile, but the dropdown list is rendered as a `position: fixed` element via `createPortal` so it can extend above the tile. Position is captured from the trigger's `getBoundingClientRect()` (re-captured on `resize` / capturing `scroll`) and pinned via `bottom = window.innerHeight - rect.top + 4` so the popup expands upward. The list has `max-height: min(50vh, 320px)`, `overflow-y: auto`, and `-webkit-overflow-scrolling: touch` so every entry stays reachable on a long device list. Click-outside dismissal listens for both `mousedown` and `touchstart`, and excludes both the anchor and the portaled popup (the popup is not a DOM descendant of the anchor since it lives in `document.body`).

The `<video>` element is set up identically to `VideoSection` for iOS Safari compatibility: `autoPlay playsInline muted` attributes on the element, `srcObject` set after the `await getUserMedia`, and a defensive `videoEl.play().catch(() => {})`. iOS Safari requires `autoPlay` because the user-gesture context expires across the await — `play()` alone fails silently.

### Architectural asymmetry: mic republishes, camera switches
Mic publishes the output of a Web Audio graph (RNNoise, gain, AEC) — `LocalParticipant.switchActiveDevice` cannot operate on it because the published track is a `MediaStreamAudioDestinationNode.stream`'s track, not a raw mic track. Mic device changes therefore unpublish/republish via `AudioManager.getFreshTrack()`. Camera publishes the raw `getUserMedia` track and uses `switchActiveDevice` for in-place swaps. **Do not unify.**

### Federation
No federation work. The LK room is at the host instance; remote peers connect to it directly. `switchActiveDevice` is room-internal and works regardless of where the room lives.

## Screen Recording (local, client only)

A take of the user's own screen, saved on their device. It is not a stream: nothing is sent to the server or to LiveKit, so it adds no load there.

| Piece | File | Role |
|---|---|---|
| Engine | `utils/screenRecorder.ts` | `ScreenRecorder`: capture → `MediaRecorder` (1 s chunks) → a `ChunkSink`. Presets, format pick, file name, audio mix |
| Controller | `utils/recordingController.ts` | `startRecording()`/`stopRecording()`, size limits, toasts, `beforeunload` guard, download |
| Store | `stores/recordingStore.ts` | Phase (`idle/starting/recording/saving`), `startedAt`, `bytes`; persists only the choices (`axon-recording`) |
| UI | `RecordingPopover.tsx`, `RecordingIndicator.tsx` | Popover on the voice bar's record button; the REC pill is mounted in `App.tsx` so it shows on every page |

**Source.** `screen`: a second `getDisplayMedia()` (the browser's picker). `share`: clones of the live LiveKit screen-share tracks (no second picker, share quality). The desktop app cannot open its own picker outside the share flow, so there only `share` is offered.

**Quality presets** (`QUALITY_PRESETS`): Low 480p15 at 0.8 Mbps, Medium (default) 720p30 at 2.5 Mbps, High 1080p30 at 6 Mbps; audio 64/96/128 kbps. The popover shows the approximate MB per minute.

**Audio.** System or tab audio comes from the capture (raw: echo cancellation, noise suppression and gain off). The microphone uses `voiceStore.inputDeviceId`. With both on they are summed in a WebAudio graph into one track. A source that was asked for and did not arrive gives a warning toast; the take continues without it.

**Container.** First supported of: MP4 (H.264 + AAC/Opus), WebM VP8, WebM VP9, plain WebM (`pickRecordingFormat`).

**Memory.** Chunks go to an `OpfsSink` (origin-private file system, on disk) and are never collected in a JS array; where OPFS writes are missing a `MemorySink` keeps them as Blob parts. A warning toast shows at 1 GiB and the take stops and saves at 2 GiB. A finished take stays in OPFS for 10 minutes so the toast's "download again" works, then it is removed; each saved take has its own timer, so starting a new take never strands an older file. A take being written holds a Web Lock named `axon-recording:<file>` until its writable closes; `cleanStaleRecordings()` (run when the app loads and before each take) removes files older than 10 minutes that no lock covers, so a closed tab's leftovers go away without touching a take another tab is still writing.

**Ending a take.** The take stops and saves when the user stops it, when the capture ends (the browser's "Stop sharing" bar, the window closing), at 2 GiB, and at the first failed disk write (the take is then lost and the file dropped, with the "couldn't save" toast). A `share` take records clones, and the app stops its share with `track.stop()`, which fires no `ended` event, so the engine checks the original share track on every chunk: stopping the share in the app or leaving the call ends the take within a second. A `screen` take owns its capture and keeps going after the call ends; the REC pill stays up to stop it. Capture, microphone and the audio mix are released whether or not saving succeeds.

**Workbench.** `dev-recording.html` renders the real voice bar, popover and pill over a seeded DM call (`?theme=cyberpunk`, `?lang=pt-BR`, `?sharing`); a browser test replaces `navigator.mediaDevices.getDisplayMedia` with a canvas capture. Cyberpunk styles are the `.rec-*` rules in `globals.css`.

---

## Self-hosted LiveKit recovery (netwatch)

The self-hosted media node is a LiveKit container on Docker over WSL2
(`networkingMode=mirrored`). HTTP 200 is not its health signal: on 2026-11-14
the container stayed `healthy` and signalling answered 200 while every ICE pair
failed, because WSL preferred the Ethernet interface wired to an unpaired mesh
satellite (no internet) and `livekit.yaml` pinned
`rtc.interfaces.includes: [eth0]`.

`deploy/voice/` contains the recovery contract:

- `netwatch.sh` runs from `axon-livekit-watchdog.timer` every two minutes. It
  finds the interface with real IPv4 egress using `SO_BINDTODEVICE` (not
  `curl --interface`, which only fixes the source address and still follows the
  broken default route), promotes that interface's default route to
  `metric 10`, rewrites `interfaces.includes` when the interface name changes,
  and restarts LiveKit when the LAN IPv4 changes.
- Media health is a real `lk load-test` (one publisher + one subscriber) every
  15 minutes; a failed test or any packet loss restarts LiveKit. HTTP 200,
  container `healthy` and a listening UDP port are explicitly not accepted as
  proof of voice. The test runs on the host itself, so it proves LiveKit
  exchanges media, not that a client outside the LAN can reach it through the
  router's NAT.
- A restart caused only by a LAN IPv4 change waits until `lk room list` shows
  no room with participants (the test's own `netwatch-*` room is ignored). A
  wrong interface or route restarts at once because media is already broken.
  An ICE test failure while a room is in use is retested on the next run and
  restarts only if it fails twice in a row.
- The local HTTP probe is retried three times inside a run, and a failure
  counts towards a restart only when the LiveKit API (`lk room list`) does not
  answer either. On 2026-11-15 the probe failed for three runs right after WSL
  booted while LiveKit was healthy, and each restart dropped the calls.
- Each run reads the container's log for publishers whose selected ICE pair is
  `srflx` on both sides at the server's own public address. That is a NAT
  hairpin: a client inside the house sends media out to the router and back
  instead of over the LAN, and a high-bitrate screen share loses packets on
  that path (13% loss and a 90p stream on 2026-11-15). The run logs
  `AVISO hairpin` once per participant and restarts nothing. For the browser
  on the server's own PC the cause is WSL mirrored mode: Windows reaches a WSL
  service on `127.0.0.1` but not on the host's LAN address unless
  `.wslconfig` sets `hostAddressLoopback=true` under `[experimental]`.
- The public tunnel is restarted only after three consecutive failures and only
  when local LiveKit and IPv4 egress are both healthy.
- The script reads the API key/secret from the existing `livekit.yaml` and
  hands them to `lk` through `LIVEKIT_API_KEY`/`LIVEKIT_API_SECRET`, never on
  the command line. Rewrites of `rtc.interfaces.includes` are scoped to the
  `interfaces:` block (never `rtc.ips.includes`) and keep the file's mode and
  owner. No secret is added to the repository or to the systemd units.
- Tests: `bash deploy/voice/test/netwatch_test.sh` (also run by the CircleCI
  `voice-ice` job).

Operational consequence: after a Windows reboot, logging in starts the WSL
distro (scheduled task `Komodo Host (WSL)`), Docker restarts the
`unless-stopped` containers, and the timer repairs the route/interface within
about a minute. Komodo does not manage these compose projects.

Install and runbook: `deploy/voice/README.md`.
