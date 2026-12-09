# WebSocket Protocol Reference

Endpoint: `GET /ws` (upgrade to WebSocket)
Transport: JSON messages over WebSocket
Source: `packages/server/src/ws/handler.ts`, `packages/server/src/ws/events.ts`, `packages/server/src/ws/watchParty.ts`

---

## Auth Flow

1. Client connects to `/ws`
2. Client sends `{ type: 'auth', token: '<jwt>', client?: 'web' | 'desktop' | 'mobile' }` within 10 seconds. `client` is optional; a missing or unrecognised value is read as `web`. The wire type is the `auth` variant of `ClientEvent` in `packages/shared/src/types.ts`, where the field is typed `ClientKind`
3. Server validates token (rejects deleted users, tokens issued before `passwordChangedAt`)
4. Server responds with `ready` event containing full client state
5. Server sets the user's live status to their chosen status (`users.chosen_status` for an account that owns its choice, native or detached; for a replicated user the home instance's last projection, or `online` if there is none) and carries it in the `ready` payload's `user.status`, broadcasts `presence_update` to friends + DM co-members + space co-members (via `collectProfileBroadcastTargetIds`); for native users, also queues a S2S `presence_update` relay to all active peers
6. Heartbeat: server pings every 30s (RFC 6455 ping frames), dead connections detected after ~65s
7. Activity: the auth message writes `users.last_client` (from `client`) and `users.last_active_day`; the first heartbeat pong of each UTC day per connection writes `users.last_active_day` alone, so a client left open for days keeps the day current. Both are day precision (UTC `YYYY-MM-DD`) and the write is skipped once the stored day already equals today, so a user's row is touched at most once per day

---

## Client → Server

### Messages
| type | fields | notes |
|------|--------|-------|
| `message_create` | channelId, content, replyToId? | SEND_MESSAGES perm; `replyToId` must name a message in the same channel |
| `message_edit` | messageId, content | author only |
| `message_delete` | messageId | author or MANAGE_MESSAGES |
| `typing_start` | channelId | 5s auto-expire |

### DM Messages
| type | fields | notes |
|------|--------|-------|
| `dm_message_create` | dmChannelId, content?, attachments?, replyToId? | member; `replyToId` must name a message in the same DM channel |
| `dm_message_edit` | messageId, content | author only |
| `dm_message_delete` | messageId | author only |
| `dm_typing_start` | dmChannelId | 5s auto-expire |

### Reactions (space + DM, auto-detected)
| type | fields | notes |
|------|--------|-------|
| `reaction_add` | messageId, emoji, burst? | ADD_REACTIONS perm (space). `emoji` must be one Unicode emoji or one well-formed custom emoji token (`isValidReactionEmoji`); anything else is dropped silently. `burst: true` adds a super reaction; absent or false is normal. A super add over your normal reaction upgrades it; a normal add over your super one is a no-op. Super adds that change a row are rate limited per user (`SuperReactionCooldown`: 20 back to back, then one per 30 s, i.e. 20 per 10 minutes); over the limit the server answers `reaction_refused` to the sender only |
| `reaction_remove` | messageId, emoji | own reactions only |

### Read State
| type | fields | notes |
|------|--------|-------|
| `channel_ack` | channelId, messageId | mark read up to message |
| `mark_unread` | channelId, messageId | `'0'` to clear all |

### Presence & Activity
| type | fields | notes |
|------|--------|-------|
| `presence_update` | status: online/idle/dnd | stored as the user's chosen status and published while connected; same path as `PATCH /api/users/@me { status }` (activity-presence.md "DB Persistence") |
| `activity_update` | activities: Activity[] | rate-limited 3s, respects showActivity |

### Voice (Space Channels)
| type | fields | notes |
|------|--------|-------|
| `voice_join` | channelId | one room per user enforced |
| `voice_leave` | — | |
| `voice_status` | isMuted, isDeafened, isCameraOn, isScreenSharing | server enforces space/permission mute |

### Voice Moderation
| type | fields | permission |
|------|--------|------------|
| `voice_space_mute` | userId, muted | MUTE_MEMBERS |
| `voice_space_deafen` | userId, deafened | DEAFEN_MEMBERS |
| `voice_move` | userId, targetChannelId | MOVE_MEMBERS |
| `voice_disconnect` | userId | DISCONNECT_MEMBERS |

All four also need the actor to outrank the target (permissions.md, "Role hierarchy"); a refusal is an `error` with `code: 'role_hierarchy'`.

### Soundboard
| type | fields | notes |
|------|--------|-------|
| `soundboard_play` | soundId | Plays a sound of the sender's current space voice room for that room. Refused (`soundboard_play_refused`) when the sender is in no space voice room (`soundboard_not_in_voice`, also without CONNECT), the sound is not of that room's space (`soundboard_sound_not_found`), the sender is space-muted, permission-muted or lacks SPEAK there (`soundboard_voice_restricted`), or the per-user cooldown is spent (`soundboard_cooldown`: 3 plays back to back, then 1 every 2 s; checked last, so refusals cost nothing). Handler: `ws/soundboard.ts`. |

### Watch Party (cinema mode)
| type | fields | notes |
|------|--------|-------|
| `watch_party_start` | channelId, url, title? | starts or replaces the channel's session, paused at 0 (or at a YouTube `t=` offset); `url` is classified by `classifyWatchPartyUrl` (shared) |
| `watch_party_stop` | channelId | ends the session |
| `watch_party_play` | channelId, positionSec? | resumes at `positionSec`, or at the live position when absent |
| `watch_party_pause` | channelId, positionSec? | pauses at `positionSec`, or at the live position when absent |
| `watch_party_seek` | channelId, positionSec | keeps play/pause as it is |
| `watch_party_rate` | channelId, playbackRate | one of `WATCH_PARTY_RATES` (0.25–2) |
| `watch_party_sync` | channelId | answered with a `watch_party_state` snapshot to the requesting socket only |

All seven require the sender to be a participant of that **space** voice room
right now and to hold CONNECT on it (the `voice_join` check). A refusal is a
`watch_party_error` to the sending socket, except for `watch_party_sync`,
which a non-participant gets no answer to at all. Positions must be finite,
`>= 0` and at most one week. Sent by the client to `getChannelOrigin(channelId)`,
so a channel homed on a federated instance is steered on that instance. See
voice.md, "Cinema Mode".

### DM Calls
| type | fields | notes |
|------|--------|-------|
| `dm_call_start` | dmChannelId?, federatedCallId? | `dmChannelId` can be null when `federatedCallId` is provided. 60s auto-timeout if not accepted |
| `dm_call_accept` | dmChannelId?, federatedCallId? | ringing→active |
| `dm_call_reject` | dmChannelId?, federatedCallId? | |
| `dm_call_end` | dmChannelId?, federatedCallId? | |

### System
| type | fields |
|------|--------|
| `auth` | token |
| `ping` | — (gets `pong`) |

---

## Server → Client

### System
| type | fields | scope |
|------|--------|-------|
| `ready` | (see Ready Payload below) | user |
| `pong` | — | user |
| `error` | message, code? | user |

### Messages
| type | fields | scope |
|------|--------|-------|
| `message_created` | message: MessageWithUser | channel (VIEW_CHANNEL) |
| `message_updated` | message: MessageWithUser | channel (VIEW_CHANNEL) |
| `message_deleted` | messageId, channelId | channel (VIEW_CHANNEL) |
| `typing` | channelId, userId, username | channel (VIEW_CHANNEL, excludes sender) |
| `reaction_added` | messageId, reaction (includes user, `burst`) | channel (VIEW_CHANNEL). Also sent for an upgrade to super: same `reaction.id`, `burst: true`; clients replace the reactor's row (`applyReactionAdded`). Older servers omit `burst`, which means normal |
| `reaction_removed` | messageId, userId, emoji | channel (VIEW_CHANNEL). Removes whichever row the user has for the emoji, normal or super |
| `reaction_refused` | messageId, emoji, burst, code, retryAfterMs? | sender only. `code: 'super_reaction_rate_limited'` with the wait in ms; the client shows the translated toast |
| `embeds_resolved` | messageId, channelId, embeds[] | channel (VIEW_CHANNEL) |

In a space channel every event above is emitted with
`connectionManager.sendToChannel`, from the REST route and from the WebSocket
handler alike, so both paths reach the same audience. (`reaction_added` and
`reaction_removed` are reused on the DM path, where they go out with
`sendToDmMembers`.) See permissions.md, "Broadcast audience".

### DM Messages
| type | fields | scope |
|------|--------|-------|
| `dm_message_created` | message: DmMessageWithUser | DM members |
| `dm_message_updated` | message: DmMessageWithUser | DM members |
| `dm_message_deleted` | messageId, dmChannelId | DM members |
| `dm_typing` | dmChannelId, userId, username | DM members (excludes sender) |
| `dm_typing_stop` | dmChannelId, userId | DM members (excludes typer) |
| `dm_embeds_resolved` | messageId, dmChannelId, embeds[] | DM members |

### Read State
| type | fields | scope |
|------|--------|-------|
| `channel_ack` | channelId, messageId | user (multi-tab sync) |
| `mark_unread` | channelId, messageId | user (multi-tab sync) |

### Presence & Activity
| type | fields | scope |
|------|--------|-------|
| `presence_update` | userId, status, activities?, homeUserId?, homeInstance? | friends + DM co-members + space co-members of the user (via `collectProfileBroadcastTargetIds`), plus self for multi-tab sync. For federated stubs, the local instance receives status and activities via S2S `presence_update` relay from the home (see `federation.md` §10 — Presence Sync) and re-broadcasts to the same recipient set, with `activities` whenever the relay changed them (empty clears). `activities` absent = unchanged. `homeUserId`/`homeInstance` are the subject row's federated identity, both null for a row native to this instance; the client keys activities and friend status by that identity (activity-presence.md "Keying"). Every emitter builds the event with `presenceUpdateFor`/`presenceUpdateEvent` (`ws/presenceEvent.ts`). Also sent when a friendship is created: each side gets the other's current status and activities (activity-presence.md "Friendship Snapshot"). Servers that predate the identity fields omit them. |
| `user_updated` | user | user, and for profile changes the profile broadcast set (`collectProfileBroadcastTargetIds`) plus self. `user` is the sanitized user, including `avatarDecoration` and `badges`. Admin badge grants and admin role changes emit it too (badges include `instance_admin`). |

### Space / Channel Management
| type | fields | scope |
|------|--------|-------|
| `space_updated` | space | space |
| `member_joined` | spaceId, member: MemberWithUser | space |
| `member_left` | spaceId, userId | space |
| `member_updated` | spaceId, member: MemberWithUser | space. A member changed their per-space profile (`nickname`, `avatar`, `bio`) through `routes/spaceProfile.ts`; also reaches the member's own other sessions. The client replaces only those three fields on the loaded roster row (`spaceStore.updateMember`, replayed onto an in-flight detail fetch like joins and leaves). |
| `member_banned` | spaceId, reason | user (banned) |
| `channel_created` | channel, spaceId | space |
| `channel_updated` | channel, spaceId | space |
| `channel_deleted` | channelId, spaceId | space |
| `category_created` | category, spaceId | space |
| `category_updated` | category, spaceId | space |
| `category_deleted` | categoryId, spaceId | space |
| `channel_layout_updated` | spaceId, channels[], categories[] | space |
| `space_layout_updated` | layout[], folders[], updatedAt? | user |

Every `MemberWithUser` (in `member_joined`, `member_updated`, the `ready` payload's space members, and the REST member lists) carries the member's per-space profile: `nickname`, `avatar` (a bare filename on the space's instance, resolved by the client against the space origin) and `bio`, each `null` when the global profile applies. A space instance that predates per-space profiles omits `avatar` and `bio`; clients read a missing field as no override. `user` is always the global profile.

### Scheduled Sessions
| type | fields | scope |
|------|--------|-------|
| `space_event_created` | spaceId, event: SpaceEvent | members with VIEW_CHANNEL on the session's channel; `event` built per recipient (`myRsvp`, `canManage`) |
| `space_event_updated` | spaceId, event: SpaceEvent | same; when the session moved channel, members who could see the old channel but not the new one get `space_event_cancelled` instead |
| `space_event_cancelled` | spaceId, eventId, channelId | members with VIEW_CHANNEL on the channel |
| `space_event_rsvp_updated` | spaceId, eventId, rsvpCounts, myRsvp? | members with VIEW_CHANNEL on the channel; `myRsvp` only to the member who answered (their other tabs), absent means "your answer did not change" |
| `space_event_reminder` | spaceId, eventId, channelId, title, startsAt, kind: `starting_soon` \| `started` | each member who answered going or maybe and can still view the channel |

Emitted by `utils/spaceEvents.ts` (`broadcastSpaceEventView`, `broadcastSpaceEventMove`, `broadcastSpaceEventCancelled`, `broadcastSpaceEventRsvp`), which iterate the same audience `sendToChannel` reaches (permissions.md, "Broadcast audience") and send per user; reminders by the scheduler in `utils/spaceEventReminders.ts`. They go out only on the space's own instance, so a federated member receives them on their connection to that instance; the client applies one only when the connection it arrived on is the space's origin (`eventStore.isSpaceOnOrigin`). No session state is in the `ready` payload: the client fetches `GET /api/spaces/:id/events` when a space opens and again after each `ready` from that origin (events sent while a connection was down are not replayed). `channel_deleted` also drops that channel's sessions client-side.

### DM Channel Management
| type | fields | scope |
|------|--------|-------|
| `dm_channel_created` | dmChannel | user |
| `dm_channel_closed` | dmChannelId | user |
| `dm_member_added` | dmChannelId, user | DM members |
| `dm_member_removed` | dmChannelId, userId | DM members |
| `dm_owner_updated` | dmChannelId, newOwnerId, newOwnerHomeUserId?, newOwnerHomeInstance? | DM members |

### Voice
| type | fields | scope |
|------|--------|-------|
| `voice_state_update` | channelId, userId, action: join/leave, channelElapsedSeconds? | space |
| `voice_status_update` | userId, channelId, isMuted, isDeafened, isCameraOn, isScreenSharing | room |
| `space_voice_state` | spaceId, voiceStates, voiceChannelElapsedSeconds, voiceUserStates, spaceVoiceStates | the joining user. Scoped per-space voice-presence snapshot pushed when a user joins a space mid-session (see below). |
| `voice_space_muted` | userId, channelId, spaceId, muted | space |
| `voice_space_deafened` | userId, channelId, spaceId, deafened | space |
| `voice_permission_muted` | userId, spaceId, muted | space |
| `voice_moved` | userId, oldChannelId, newChannelId | user (target) |
| `voice_disconnected` | userId, channelId, reason? | user (target) |
reason: `'displaced'` (new tab) | `'session_closed'`

### Soundboard
| type | fields | scope |
|------|--------|-------|
| `soundboard_played` | spaceId, channelId, userId, sound: SoundboardSound | room: the participants of that voice room only (`room.participants`), the player included; not the rest of the space |
| `soundboard_play_refused` | soundId, code, retryAfterMs? | user (the player). `retryAfterMs` with `soundboard_cooldown` |
| `soundboard_sound_created` | sound | space |
| `soundboard_sound_updated` | sound | space |
| `soundboard_sound_deleted` | spaceId, soundId | space |

### Custom emoji
| type | fields | scope |
|------|--------|-------|
| `space_emoji_created` | emoji: SpaceEmoji | space |
| `space_emoji_updated` | emoji: SpaceEmoji (after a rename) | space |
| `space_emoji_deleted` | spaceId, emojiId | space |

Sent by the space's own instance, so the client applies them under that origin (`stores/emojiStore.ts`, emoji.md). The client also refetches the origin's whole list (`GET /api/users/@me/emojis`) on every `ready`, since edits made while the socket was down never arrive.

### Watch Party (cinema mode)
| type | fields | scope |
|------|--------|-------|
| `watch_party_state` | channelId, session: WatchPartySession \| null, action: start/stop/play/pause/seek/rate/snapshot, serverNow, actorId? | after a change: the participants of the voice room (`sendToRoomParticipants`, every socket of each); `snapshot`: the one socket that sent `voice_join` or `watch_party_sync`. `session: null` = no watch party. `serverNow` is the server clock in ms at send time, the sample clients estimate their clock offset from. `actorId` (who made the change, an id on this instance) is absent on snapshots. |
| `watch_party_error` | channelId, code: ErrorCode | the refused socket. Codes: `watch_party_not_in_channel`, `watch_party_invalid_url`, `watch_party_unsupported_youtube_url`, `watch_party_protected_service`, `watch_party_no_session`, `watch_party_invalid_request`, `voice_connect_forbidden`, `channel_not_found`. A missing `channelId` is a plain `error` with `code: 'watch_party_invalid_request'`. |

Every successful `voice_join`, including the re-registration of a session the
user already holds, ends with a `watch_party_state` `snapshot` for that channel
to the joining socket. The session lives in server memory and is cleared when
the voice room closes (`ConnectionManager.onSpaceRoomClosed`); it is not part
of the `ready` payload.

### DM Calls
| type | fields | scope |
|------|--------|-------|
| `dm_call_incoming` | dmChannelId?, federatedCallId, callerId, callerName, callOrigin?, livekitUrl?, livekitToken? | DM members (excludes caller). `dmChannelId` can be null for Path B federated calls (no local DM channel). `callOrigin` identifies the hosting instance for cross-instance calls. |
| `dm_call_accepted` | dmChannelId?, federatedCallId? | DM members |
| `dm_call_rejected` | dmChannelId?, federatedCallId? | DM members |
| `dm_call_ended` | dmChannelId?, federatedCallId? | DM members |
| `dm_call_undeliverable` | Sent to the originator when a call relay (start / accept / reject / end) to one or more peers fails. Includes `phase: 'start' \| 'accept' \| 'reject' \| 'end' \| 'host_unreachable'` identifying the action; `failures[]` enumerates failed peers with a `reason` (`peer_rejected` / `peer_awaiting_approval` / `peer_transient_failure` / `livekit_unavailable` / `no_recipient`). `terminal: true` means local call state should be (or has been) torn down; `terminal: false` is informational. See `docs/systems/voice.md` for the full phase × terminal matrix. | originator (caller / acceptor / rejector / ender) |

### Social
| type | fields | scope |
|------|--------|-------|
| `friend_request_received` | request | user (target) |
| `friend_request_accepted` | friend, requestId | user (requester) |
| `friend_request_declined` | requestId, userId | user (requester) |
| `friend_request_cancelled` | requestId, userId | user (target) |
| `friend_removed` | userId | user |

### Discovery
| type | fields | scope |
|------|--------|-------|
| `join_request_received` | request | space (managers) |
| `join_request_accepted` | request, space | user (requester) |
| `join_request_declined` | request | user (requester) |

### Federation
| type | fields | scope |
|------|--------|-------|
| `federation_file_rejected` | messageId, dmChannelId, attachmentId, affectedUsers[] | DM members |
| `federation_approval_request_received` | — (refetch trigger; payload: `{ type }`) | admins. Fires for **both** inbound peering requests (remote → us) AND outbound queue creation when the [Outbound Peering Gate](federation.md#outbound-peering-gate) creates a `peer_approval_requests` row in response to a user_action. Payload shape unchanged from the inbound-only behavior; only the firing surface widened. |
| `federation_peer_reset_detected` | `{ origin: string }` | admins. Fires from `markPeerReset` when a peer's advertised instance epoch differs from the trusted baseline (a wipe-and-reinstall on the same domain — see [Reset Detection](federation.md#reset-detection-markpeerreset--utilsfederationresetts)). Detection-only: the peer was routed to `needs_attention` (reason `peer_reset_detected`) with no rekey/tombstone. Paired with a `federation_peers_changed` broadcast. **Client handler:** `onFederationPeerResetDetected(cb)` (`useWebSocket.ts`) — the FederationPanel's Reset-cleanup surface subscribes and refetches `GET /api/federation/peers` + `GET /api/federation/reset-events`, raising a persistent banner with one-click Re-peer (see `admin.md` "FederationPanel", `client-federation.md` §8). |
| `peering_subscription_changed` | — (refetch trigger; payload: `{ type }`) | the subscribing user (all of their connected sessions). Fires when a `peer_approval_subscribers` row belonging to the user is created, modified, or deleted (gate fan-in, user cancel, parent cascade). Client refetches `GET /api/federation/peering-subscriptions`. |
| `peering_notification_received` | `{ type, kind: 'approved' \| 'denied' \| 'expired' }` | the user the notification belongs to. Fires when a `peer_approval_notifications` row is created (`onPeerActivated` outbound fanout, outbound `/deny` fanout, janitor outbound expiry). Client refetches `GET /api/federation/peering-notifications` and may surface a transient toast for online users. |

**S2S relay-only event (not a direct client WS event):**

`read_state_update` — sent peer-to-peer via the federation relay when a user acknowledges a DM channel on one instance. The receiving instance processes it, upserts the `read_states` row, and then emits a standard `channel_ack` event to the user's local WebSocket connections. The relay event itself is never forwarded to clients directly.

---

## Ready Payload

```typescript
{
  type: 'ready',
  user: User,
  spaces: SpaceWithChannelsAndMembers[],
  dmChannels: DmChannel[],
  folders?: SpaceFolder[],
  spaceLayout?: SpaceLayoutItem[] | null,
  layoutUpdatedAt?: number,
  voiceStates?: Record<channelId, userId[]>,
  voiceChannelElapsedSeconds?: Record<channelId, number>,
  voiceUserStates?: Record<string, { isMuted, isDeafened, isCameraOn, isScreenSharing }>,
  spaceVoiceStates?: Record<string, { spaceMuted, spaceDeafened, permissionMuted }>,
  readStates?: ReadState[],
  activeCalls?: ActiveCallInfo[],  // includes federatedCallHost?, livekitUrl?, livekitToken? for federated calls
  userActivities?: Record<userId, Activity[]>,  // space members, DM members and friends; keys are this instance's row ids
  userActivityIdentities?: Record<userId, { homeUserId: string | null, homeInstance: string | null }>,  // identity of each userActivities key; null pair = native row
  rejectedPeerOrigins: string[],         // origins with status 'rejected'; used for DM unreachable indicators
  awaitingApprovalPeerOrigins: string[], // origins with status 'awaiting_approval'
  pendingApprovalCount: number           // count of peer_approval_requests rows; only non-zero for admins
}
```

**Federated users:** When the connecting user is federated (`homeInstance` is set), the ready payload carries their DMs on this instance like anyone else's: `dmChannels` (this instance's copies, each with its `federatedId`, which is how the client shows a conversation it also gets from the user's home once) and `activeCalls` for those memberships. `readStates` is filtered to the space channels and DMs in the payload, and a DM with messages but no read state yet gets one at its newest message, so conversations mirrored here before the user first connected do not show as unread.

**Voice-state assembly:** `voiceStates` / `voiceChannelElapsedSeconds` / `voiceUserStates` / `spaceVoiceStates` for each of the user's spaces are produced by `ConnectionManager.buildSpaceVoiceState(spaceId, userId)` — the single source of truth shared with the mid-session join push (see below). `voiceChannelElapsedSeconds` is a whole-second duration computed from the in-memory `VoiceRoom.startedAt`; clients advance that duration from receipt time, so server/client clock skew cannot change the value. It disappears when the room becomes empty. Because rooms are intentionally in-memory, a server restart clears both occupancy and its duration until participants reconnect; this is not persisted to the database. Voice presence is VIEW_CHANNEL-filtered per `computePermissions`: a user is never told who occupies a voice channel they cannot see.

### Mid-session space join — `space_voice_state` push

The `ready` payload is the **only** carrier of voice presence at connect time. When a user joins a space *mid-session* (invite, public join, or join-request approval) without reloading, they would otherwise see empty voice channels until a refresh, because `member_joined` carries no voice state and `GET /api/spaces/:id` (the channel-sidebar hydrator) has none either.

To close this, `ConnectionManager.addUserSpace(userId, spaceId)` — the single chokepoint every join path funnels through, and which is **not** used on reconnect (that path uses `setUserSpaces`) — builds the same per-space snapshot via `buildSpaceVoiceState` and pushes it to the joining user as a `space_voice_state` event. Delivery rides the same ordered WebSocket as the `voice_state_update` deltas, so there is no snapshot-vs-stream race. The push is skipped when the space has no active voice and no restrictions (e.g. space creation). The client applies it scoped to `spaceId` (`utils/voiceStateSync.applySpaceVoiceState`): it merges occupants/statuses and rebuilds only that space's restriction keys, never disturbing voice state in other spaces.
