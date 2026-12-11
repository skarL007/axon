import { sqliteTable, text, integer, primaryKey, foreignKey, real, unique, index, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  username: text('username').unique().notNull(),
  displayName: text('display_name'),
  passwordHash: text('password_hash').notNull(),
  avatar: text('avatar'),
  /** Live presence: the chosen status while connected, 'offline' with no connection. */
  status: text('status').default('offline'),
  /**
   * The status the user picked ('online' | 'idle' | 'dnd'). Survives disconnects
   * and restarts; published as `status` when a connection authenticates.
   * Meaningful only on rows that own their choice (native or detached,
   * `ownsChosenStatus` in @backspace/shared): a replicated row's copy is never
   * read or written.
   */
  chosenStatus: text('chosen_status').notNull().default('online'),
  customStatus: text('custom_status'),
  isAdmin: integer('is_admin').default(0),
  isGuest: integer('is_guest').notNull().default(0),
  homeInstance: text('home_instance'),
  homeUserId: text('home_user_id'),
  replicatedInstances: text('replicated_instances').default('[]'),
  banner: text('banner'),
  accentColor: text('accent_color'),
  avatarColor: text('avatar_color'),
  profileStyle: text('profile_style'),
  /** Chosen avatar decoration id (`AVATAR_DECORATIONS`); null means none. */
  avatarDecoration: text('avatar_decoration'),
  /**
   * JSON array of profile badge ids. On an account this instance owns: the
   * badges an instance admin granted (`GRANTABLE_BADGES`); the derived ones are
   * computed, never stored. On a replicated row: the full list its home reports.
   */
  badges: text('badges'),
  bio: text('bio'),
  isDeleted: integer('is_deleted').default(0),
  discoverable: integer('discoverable').default(1),
  profileUpdatedAt: integer('profile_updated_at'),
  passwordChangedAt: integer('password_changed_at'),
  showActivity: integer('show_activity').notNull().default(1),
  federationRegistryUpdatedAt: integer('federation_registry_updated_at').default(0),
  federationHealPending: integer('federation_heal_pending').default(0),
  federationHomeOrphaned: integer('federation_home_orphaned').default(0),
  /** UTC day (YYYY-MM-DD) of the last authenticated WebSocket activity; written at most once per day. */
  lastActiveDay: text('last_active_day'),
  /** 'web' | 'desktop' | 'mobile', from the client's auth message. */
  lastClient: text('last_client'),
  createdAt: integer('created_at').notNull(),
}, (table) => ({
  /**
   * Every federated identity lookup starts with `home_user_id = ?`
   * (`resolveRelayActor`, `resolveLocalUser`, the relay mention lists).
   * Single column on purpose: a home user id matches about one row, and most
   * pair lookups compare `home_instance` normalized or in code, where a
   * composite's second column cannot be used.
   */
  homeUserIdx: index('idx_users_home_user_id').on(table.homeUserId),
}));

export const spaces = sqliteTable('spaces', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  icon: text('icon'),
  banner: text('banner'),
  avatarColor: text('avatar_color'),
  ownerId: text('owner_id').notNull().references(() => users.id),
  inviteCode: text('invite_code').unique(),
  allowGuestJoin: integer('allow_guest_join').notNull().default(0),
  visibility: text('visibility').default('private'),
  directoryListed: integer('directory_listed').notNull().default(0),
  description: text('description'),
  createdAt: integer('created_at').notNull(),
});

export const spaceMembers = sqliteTable('space_members', {
  spaceId: text('space_id').notNull().references(() => spaces.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /**
   * Per-space profile. Each overrides the user's global
   * value inside this space only; null means "use the global one".
   * `avatar` is a bare upload filename on this instance, like `users.avatar`.
   */
  nickname: text('nickname'),
  avatar: text('avatar'),
  bio: text('bio'),
  joinedAt: integer('joined_at').notNull(),
}, (table) => ({
  pk: primaryKey({ columns: [table.spaceId, table.userId] }),
  userIdx: index('idx_space_members_user_id').on(table.userId),
}));

export const channelCategories = sqliteTable('channel_categories', {
  id: text('id').primaryKey(),
  spaceId: text('space_id').notNull().references(() => spaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  position: integer('position').default(0),
  createdAt: integer('created_at').notNull(),
}, (table) => ({
  spaceIdx: index('idx_channel_categories_space_id').on(table.spaceId),
}));

export const channels = sqliteTable('channels', {
  id: text('id').primaryKey(),
  spaceId: text('space_id').notNull().references(() => spaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  type: text('type').notNull(),
  topic: text('topic'),
  position: integer('position').default(0),
  categoryId: text('category_id'),
  createdAt: integer('created_at').notNull(),
}, (table) => ({
  spaceIdx: index('idx_channels_space_id').on(table.spaceId),
}));

export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  channelId: text('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id),
  replyToId: text('reply_to_id'),
  content: text('content'),
  editedAt: integer('edited_at'),
  createdAt: integer('created_at').notNull(),
}, (table) => ({
  replyToFk: foreignKey({
    columns: [table.replyToId],
    foreignColumns: [table.id],
  }).onDelete('set null'),
  channelIdx: index('idx_messages_channel_id').on(table.channelId),
  userIdx: index('idx_messages_user_id').on(table.userId),
}));

export const attachments = sqliteTable('attachments', {
  id: text('id').primaryKey(),
  messageId: text('message_id').references(() => messages.id, { onDelete: 'cascade' }),
  dmMessageId: text('dm_message_id').references(() => dmMessages.id, { onDelete: 'cascade' }),
  uploaderId: text('uploader_id'),
  filename: text('filename').notNull(),
  originalName: text('original_name').notNull(),
  mimetype: text('mimetype').notNull(),
  size: integer('size').notNull(),
  thumbnailFilename: text('thumbnail_filename'),
  width: integer('width'),
  height: integer('height'),
  duration: real('duration'),
  // Tri-state web-playability for video attachments: 1 = decodable in a
  // browser <video>, 0 = known-undecodable (e.g. HEVC .mov), NULL = unknown
  // (codec unprobed / non-video). Drives the client's download fallback.
  playable: integer('playable', { mode: 'boolean' }),
  sourceUrl: text('source_url'),
  federationStatus: text('federation_status'),
  federationMeta: text('federation_meta'),
  createdAt: integer('created_at').notNull(),
}, (table) => ({
  messageIdx: index('idx_attachments_message_id').on(table.messageId),
  dmMessageIdx: index('idx_attachments_dm_message_id').on(table.dmMessageId),
}));

export const embeds = sqliteTable('embeds', {
  id: text('id').primaryKey(),
  messageId: text('message_id').references(() => messages.id, { onDelete: 'cascade' }),
  dmMessageId: text('dm_message_id').references(() => dmMessages.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  embedType: text('embed_type').notNull(),
  provider: text('provider'),
  title: text('title'),
  description: text('description'),
  image: text('image'),
  embedUrl: text('embed_url'),
  width: integer('width'),
  height: integer('height'),
  color: text('color'),
  createdAt: integer('created_at').notNull(),
}, (table) => ({
  messageIdx: index('idx_embeds_message_id').on(table.messageId),
  dmMessageIdx: index('idx_embeds_dm_message_id').on(table.dmMessageId),
}));

export const dmChannels = sqliteTable('dm_channels', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id'),
  federatedId: text('federated_id'),
  ownerHomeUserId: text('owner_home_user_id'),
  ownerHomeInstance: text('owner_home_instance'),
  deletedAt: integer('deleted_at'),
  createdAt: integer('created_at').notNull(),
  name: text('name'),
  icon: text('icon'),
  metadataUpdatedAt: integer('metadata_updated_at').default(0).notNull(),
}, (table) => ({
  federatedIdx: uniqueIndex('idx_dm_federated')
    .on(table.federatedId)
    .where(sql`federated_id IS NOT NULL`),
}));

export const dmMembers = sqliteTable('dm_members', {
  dmChannelId: text('dm_channel_id').notNull().references(() => dmChannels.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  closed: integer('closed').default(0),
}, (table) => ({
  pk: primaryKey({ columns: [table.dmChannelId, table.userId] }),
  userIdx: index('idx_dm_members_user_id').on(table.userId),
}));

export const dmMessages = sqliteTable('dm_messages', {
  id: text('id').primaryKey(),
  dmChannelId: text('dm_channel_id').notNull().references(() => dmChannels.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id),
  replyToId: text('reply_to_id'),
  content: text('content'),
  type: text('type').notNull().default('user'),
  editedAt: integer('edited_at'),
  sourceInstance: text('source_instance'),
  sourceMessageId: text('source_message_id'),
  encryptionVersion: integer('encryption_version').default(0),
  createdAt: integer('created_at').notNull(),
}, (table) => ({
  replyToFk: foreignKey({
    columns: [table.replyToId],
    foreignColumns: [table.id],
  }).onDelete('set null'),
  channelIdx: index('idx_dm_messages_dm_channel_id').on(table.dmChannelId),
  userIdx: index('idx_dm_messages_user_id').on(table.userId),
  sourceUniqueIdx: uniqueIndex('idx_dm_messages_source_unique')
    .on(table.sourceInstance, table.sourceMessageId)
    .where(sql`source_instance IS NOT NULL`),
}));

export const friends = sqliteTable('friends', {
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  friendId: text('friend_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: integer('created_at').notNull(),
}, (table) => ({
  pk: primaryKey({ columns: [table.userId, table.friendId] }),
  userIdx: index('idx_friends_user_id').on(table.userId),
  friendIdx: index('idx_friends_friend_id').on(table.friendId),
}));

export const friendRequests = sqliteTable('friend_requests', {
  id: text('id').primaryKey(),
  fromId: text('from_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  toId: text('to_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  status: text('status').default('pending'), // 'pending', 'accepted', 'declined'
  createdAt: integer('created_at').notNull(),
  relayMessageId: text('relay_message_id'),  // entityId of the originating relay event; null for local-only requests. Used by the rollback hook in federationRollback.ts to find rows for deletion when a federated friend_request_create is permanently rejected.
}, (table) => ({
  toIdx: index('idx_friend_requests_to_id').on(table.toId),
  fromIdx: index('idx_friend_requests_from_id').on(table.fromId),
  relayMessageIdx: index('idx_friend_requests_relay_message_id').on(table.relayMessageId),
}));

export const reactions = sqliteTable('reactions', {
  id: text('id').primaryKey(),
  messageId: text('message_id').notNull().references(() => messages.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  emoji: text('emoji').notNull(),
  createdAt: integer('created_at').notNull(),
  /** A super reaction. One row per user per emoji per message, normal or super. */
  burst: integer('burst', { mode: 'boolean' }).notNull().default(false),
}, (table) => ({
  messageIdx: index('idx_reactions_message_id').on(table.messageId),
  userEmojiUnique: uniqueIndex('idx_reactions_message_user_emoji').on(table.messageId, table.userId, table.emoji),
}));

export const dmReactions = sqliteTable('dm_reactions', {
  id: text('id').primaryKey(),
  dmMessageId: text('dm_message_id').notNull().references(() => dmMessages.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  emoji: text('emoji').notNull(),
  createdAt: integer('created_at').notNull(),
  /** A super reaction. One row per user per emoji per message, normal or super. */
  burst: integer('burst', { mode: 'boolean' }).notNull().default(false),
}, (table) => ({
  dmMessageIdx: index('idx_dm_reactions_dm_message_id').on(table.dmMessageId),
  userEmojiUnique: uniqueIndex('idx_dm_reactions_message_user_emoji').on(table.dmMessageId, table.userId, table.emoji),
}));

export const roles = sqliteTable('roles', {
  id: text('id').primaryKey(),
  spaceId: text('space_id').notNull().references(() => spaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  color: text('color').default('#b9bbbe'),
  position: integer('position').default(0),
  permissions: text('permissions'), // JSON string of permission keys
  createdAt: integer('created_at').notNull(),
}, (table) => ({
  spaceIdx: index('idx_roles_space_id').on(table.spaceId),
}));

export const memberRoles = sqliteTable('member_roles', {
  spaceId: text('space_id').notNull().references(() => spaces.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  roleId: text('role_id').notNull().references(() => roles.id, { onDelete: 'cascade' }),
}, (table) => ({
  pk: primaryKey({ columns: [table.spaceId, table.userId, table.roleId] }),
  userSpaceIdx: index('idx_member_roles_user_id_space_id').on(table.userId, table.spaceId),
}));

export const channelOverrides = sqliteTable('channel_overrides', {
  channelId: text('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  targetType: text('target_type').notNull(), // 'role' | 'member'
  targetId: text('target_id').notNull(), // role ID or user ID
  allow: text('allow').notNull().default('0'), // BigInt decimal string
  deny: text('deny').notNull().default('0'), // BigInt decimal string
}, (table) => ({
  pk: primaryKey({ columns: [table.channelId, table.targetType, table.targetId] }),
  channelIdx: index('idx_channel_overrides_channel_id').on(table.channelId),
}));

export const categoryOverrides = sqliteTable('category_overrides', {
  categoryId: text('category_id').notNull().references(() => channelCategories.id, { onDelete: 'cascade' }),
  targetType: text('target_type').notNull(),
  targetId: text('target_id').notNull(),
  allow: text('allow').notNull().default('0'),
  deny: text('deny').notNull().default('0'),
}, (table) => ({
  pk: primaryKey({ columns: [table.categoryId, table.targetType, table.targetId] }),
  categoryIdx: index('idx_category_overrides_category_id').on(table.categoryId),
}));

export const readStates = sqliteTable('read_states', {
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  channelId: text('channel_id').notNull(),
  lastReadMessageId: text('last_read_message_id').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, (table) => ({
  pk: primaryKey({ columns: [table.userId, table.channelId] }),
  userIdx: index('idx_read_states_user_id').on(table.userId),
}));

export const spaceFolders = sqliteTable('space_folders', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name'),
  color: text('color'),
  position: integer('position').default(0),
  createdAt: integer('created_at').notNull(),
});

export const spaceFolderMembers = sqliteTable('space_folder_members', {
  folderId: text('folder_id').notNull().references(() => spaceFolders.id, { onDelete: 'cascade' }),
  spaceId: text('space_id').notNull(), // No FK — federated space IDs don't exist locally
  position: integer('position').default(0),
}, (table) => ({
  pk: primaryKey({ columns: [table.folderId, table.spaceId] }),
}));

export const userSpaceLayout = sqliteTable('user_space_layout', {
  userId: text('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  layout: text('layout').notNull().default('[]'),
  updatedAt: integer('updated_at').notNull(),
});

export const instanceSettings = sqliteTable('instance_settings', {
  id: integer('id').primaryKey().default(1),
  instanceName: text('instance_name').default('Axon'),
  workerId: integer('worker_id'),
  instanceId: text('instance_id'),
  discoveryEnabled: integer('discovery_enabled').notNull().default(1),
  maxBitrateKbps: integer('max_bitrate_kbps').notNull().default(20000),
  minBitrateKbps: integer('min_bitrate_kbps').notNull().default(500),
  bitrateStepKbps: integer('bitrate_step_kbps').notNull().default(500),
  allowedResolutions: text('allowed_resolutions').notNull().default('540,720,1080'),
  allowedFramerates: text('allowed_framerates').notNull().default('30,45,60'),
  maxResolution: integer('max_resolution').notNull().default(1080),
  maxFramerate: integer('max_framerate').notNull().default(60),
  registrationOpen: integer('registration_open'),  // null = use env var default, 0/1 = explicit
  federatedRegistrationOpen: integer('federated_registration_open').notNull().default(1),
  gifApiKey: text('gif_api_key'),
  bitrateMatrixOverrides: text('bitrate_matrix_overrides'),
  allowCustomBitrate: integer('allow_custom_bitrate').notNull().default(1),
  maxUploadSizeBytes: integer('max_upload_size_bytes'),
  federationRelayEnabled: integer('federation_relay_enabled').notNull().default(1),
  federationRelayTtlDays: integer('federation_relay_ttl_days').notNull().default(30),
  defaultAutoRotateIntervalDays: integer('default_auto_rotate_interval_days').notNull().default(90),
  autoAcceptPeering: integer('auto_accept_peering').notNull().default(0),
  /** null = never asked, 0 = off, 1 = on. */
  telemetryEnabled: integer('telemetry_enabled'),
  /** Random UUID, minted on the first off-to-on transition and kept through off. Never the federation instance_id. */
  telemetryId: text('telemetry_id'),
  /** Last UTC day successfully reported. */
  telemetryLastDay: text('telemetry_last_day'),
  /** JSON { day, status } of the last failed attempt, null after a success. */
  telemetryLastError: text('telemetry_last_error'),
  /** The server version running when telemetry was last switched off; the ask returns on the next minor. */
  telemetryDeclinedVersion: text('telemetry_declined_version'),
  /** The admin allows spaces on this instance to be listed in the directory. */
  directoryEnabled: integer('directory_enabled').notNull().default(0),
  /** A directory ping is owed. Survives restarts and the toggle being off. */
  directoryDirty: integer('directory_dirty').notNull().default(0),
  /** ms timestamp of the last successful directory ping. */
  directoryLastPingAt: integer('directory_last_ping_at'),
  /** JSON DirectoryPingError of the last failed ping, null after a success. */
  directoryLastError: text('directory_last_error'),
  /** People on this instance see spaces from other instances in Explore. */
  directoryBrowseEnabled: integer('directory_browse_enabled').notNull().default(1),
  /** The web client's Axon info page shows the Support card. Hides only that card; the server does nothing else with it. */
  supportCardEnabled: integer('support_card_enabled', { mode: 'boolean' }).notNull().default(true),
  /** First-boot timestamp (ms); backfilled by ensureDefaults, so non-null after boot. */
  installedAt: integer('installed_at'),
  updatedAt: integer('updated_at').notNull(),
});

export const bans = sqliteTable('bans', {
  spaceId: text('space_id').notNull().references(() => spaces.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  reason: text('reason'),
  bannedBy: text('banned_by').references(() => users.id),
  createdAt: integer('created_at').notNull(),
}, (table) => ({
  pk: primaryKey({ columns: [table.spaceId, table.userId] }),
  spaceIdx: index('idx_bans_space_id').on(table.spaceId),
}));

export const joinRequests = sqliteTable('join_requests', {
  id: text('id').primaryKey(),
  spaceId: text('space_id').notNull().references(() => spaces.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  message: text('message'),
  status: text('status').notNull().default('pending'),
  decidedBy: text('decided_by').references(() => users.id),
  createdAt: integer('created_at').notNull(),
  decidedAt: integer('decided_at'),
}, (table) => ({
  spaceStatusIdx: index('idx_join_requests_space_id_status').on(table.spaceId, table.status),
}));

export const voiceRestrictions = sqliteTable('voice_restrictions', {
  spaceId: text('space_id').notNull().references(() => spaces.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  restrictionType: text('restriction_type').notNull(), // 'mute' | 'deafen'
  moderatorId: text('moderator_id').references(() => users.id),
  createdAt: integer('created_at').notNull(),
}, (table) => ({
  pk: primaryKey({ columns: [table.spaceId, table.userId, table.restrictionType] }),
  spaceIdx: index('idx_voice_restrictions_space_id').on(table.spaceId),
}));

/**
 * Soundboard sounds of a space. The file lives in the upload directory under
 * `filename` (its attachment row is dropped when the sound is created, as for
 * space icons, and the storage janitor treats `filename` as referenced). See
 * docs/systems/sounds.md ("Soundboard").
 */
export const soundboardSounds = sqliteTable('soundboard_sounds', {
  id: text('id').primaryKey(),
  spaceId: text('space_id').notNull().references(() => spaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  emoji: text('emoji'),
  /** Per-sound volume, 0–100. */
  volume: integer('volume').notNull().default(100),
  filename: text('filename').notNull(),
  /** Container detected from the bytes: audio/mpeg, audio/ogg, audio/wav or audio/webm. */
  mimetype: text('mimetype').notNull(),
  size: integer('size').notNull(),
  durationMs: integer('duration_ms').notNull(),
  /** Uploader's id on this instance; cleared if that user row is ever hard-deleted. */
  createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, (table) => ({
  spaceIdx: index('idx_soundboard_sounds_space_id').on(table.spaceId),
}));

/**
 * Custom emoji of a space (docs/systems/emoji.md). The id is the snowflake of
 * the attachment the image was uploaded as; that row is dropped when the emoji
 * is created and the re-encoded file is referenced from here only.
 */
export const spaceEmojis = sqliteTable('space_emojis', {
  id: text('id').primaryKey(),
  spaceId: text('space_id').notNull().references(() => spaces.id, { onDelete: 'cascade' }),
  /** 2–32 of `[A-Za-z0-9_]`; unique within the space ignoring case. */
  name: text('name').notNull(),
  animated: integer('animated', { mode: 'boolean' }).notNull().default(false),
  /** Re-encoded WebP in the upload dir: `emoji-<id>.webp`. */
  filename: text('filename').notNull(),
  /** Uploader's id on this instance; cleared if that user row is ever hard-deleted. */
  createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, (table) => ({
  spaceIdx: index('idx_space_emojis_space_id').on(table.spaceId),
  spaceNameIdx: uniqueIndex('idx_space_emojis_space_name').on(table.spaceId, sql`lower(${table.name})`),
}));

export const federationPeers = sqliteTable('federation_peers', {
  id: text('id').primaryKey(),
  origin: text('origin').notNull().unique(),
  instanceName: text('instance_name'),
  hmacSecret: text('hmac_secret').notNull(),
  status: text('status').notNull().default('active'),
  // Who caused this row to exist. Only 'admin' is proof that a local admin
  // deliberately authorized peering with this origin, which is what the
  // inbound /peer/accept gate consults when autoAcceptPeering = 0:
  //   'admin'  — POST /peer/initiate, or an approval/denial decision in
  //              routes/federation/handlers/approvals.ts.
  //   'auto'   — created by local traffic without an admin decision: the
  //              outbox placeholder, or ensurePeered() auto-peering.
  //   'remote' — created by an inbound /peer/accept from the remote itself.
  // Rows that predate this column read as 'auto' (fail closed): a stale
  // pending row cannot stand in for an admin decision.
  initiatedBy: text('initiated_by', { enum: ['admin', 'auto', 'remote'] }).notNull().default('auto'),
  lastSeenAt: integer('last_seen_at'),
  lastFailureAt: integer('last_failure_at'),
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  consecutiveAuthFailures: integer('consecutive_auth_failures').notNull().default(0),
  lastProbeAt: integer('last_probe_at'),
  probeAttempts: integer('probe_attempts').notNull().default(0),
  lastSyncedAt: integer('last_synced_at').default(0),
  remoteMaxUploadSize: integer('remote_max_upload_size'),
  nonceSupported: integer('nonce_supported').notNull().default(0),
  pendingHmacSecret: text('pending_hmac_secret'),
  secretRotationAt: integer('secret_rotation_at'),
  secretRotatedAt: integer('secret_rotated_at'),
  autoRotateIntervalDays: integer('auto_rotate_interval_days').notNull().default(90),
  createdAt: integer('created_at').notNull(),
  approvalToken: text('approval_token'),
  peerInstanceId: text('peer_instance_id'),
  observedPeerInstanceId: text('observed_peer_instance_id'),
  needsAttentionReason: text('needs_attention_reason'),
});

// Records a detected federated-peer reset (same origin, new instance epoch).
// One row per origin; upserted when a live epoch change is observed, resolved
// once stale replicated identities are healed.
export const federationResetEvents = sqliteTable('federation_reset_events', {
  origin: text('origin').primaryKey(),
  deadEpoch: text('dead_epoch').notNull(),
  newEpoch: text('new_epoch'),
  detectedAt: integer('detected_at').notNull(),
  resolvedAt: integer('resolved_at'),
  stubCount: integer('stub_count').notNull().default(0),
  orphanedAccountCount: integer('orphaned_account_count').notNull().default(0),
  acknowledgedAt: integer('acknowledged_at'),
});

// One-time proof tokens for detached-account re-attach (re-attach spec §3.1).
// Minted by POST /api/auth/attach-proof for a logged-in native user, verified
// once by a peer via POST /api/federation/verify-attach-proof. Expired/used
// rows are deleted opportunistically on each mint.
export const federationAttachProofs = sqliteTable('federation_attach_proofs', {
  token: text('token').primaryKey(),
  homeUserId: text('home_user_id').notNull(),
  targetDomain: text('target_domain').notNull(),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  usedAt: integer('used_at'),
});

// SQL-level CHECK constraint enforces (direction='inbound' → hmac_secret NOT NULL).
// See packages/server/drizzle/0003_brave_inhumans.sql. drizzle-kit cannot represent
// CHECK constraints in its snapshot, so any future migration that recreates this
// table MUST re-add the CHECK clause by hand. The snapshot WILL silently drop it
// otherwise.
export const peerApprovalRequests = sqliteTable('peer_approval_requests', {
  id: text('id').primaryKey(),
  origin: text('origin').notNull(),
  direction: text('direction', { enum: ['inbound', 'outbound'] }).notNull().default('inbound'),
  instanceName: text('instance_name'),
  hmacSecret: text('hmac_secret'),
  requestedAt: integer('requested_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  approvalToken: text('approval_token'),
}, (table) => ({
  uniqOriginDirection: unique().on(table.origin, table.direction),
}));

export const peerApprovalSubscribers = sqliteTable('peer_approval_subscribers', {
  id: text('id').primaryKey(),
  requestId: text('request_id').notNull().references(() => peerApprovalRequests.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  triggerReason: text('trigger_reason').notNull(),
  triggerTarget: text('trigger_target').notNull(),
  createdAt: integer('created_at').notNull(),
}, (table) => ({
  uniqSubscription: unique().on(table.requestId, table.userId, table.triggerReason, table.triggerTarget),
  userIdx: index('idx_peer_approval_subscribers_user_id').on(table.userId),
}));

export const peerApprovalNotifications = sqliteTable('peer_approval_notifications', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind', { enum: ['approved', 'denied', 'expired'] }).notNull(),
  peerOrigin: text('peer_origin').notNull(),
  triggerReason: text('trigger_reason').notNull(),
  triggerTarget: text('trigger_target').notNull(),
  createdAt: integer('created_at').notNull(),
  readAt: integer('read_at'),
}, (table) => ({
  userIdx: index('idx_peer_approval_notifications_user_id').on(table.userId),
}));

export const federationOutbox = sqliteTable('federation_outbox', {
  id: text('id').primaryKey(),
  peerId: text('peer_id').notNull().references(() => federationPeers.id, { onDelete: 'cascade' }),
  contextId: text('context_id').notNull(),
  entityId: text('entity_id').notNull(),
  contextType: text('context_type').notNull().default('dm'),
  eventType: text('event_type').notNull(),
  payload: text('payload').notNull(),
  encryptionVersion: integer('encryption_version').default(0),
  attempts: integer('attempts').default(0),
  nextRetryAt: integer('next_retry_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  createdAt: integer('created_at').notNull(),
}, (table) => ({
  uniquePerPeerMessage: unique().on(table.peerId, table.entityId),
  retryIdx: index('idx_outbox_retry').on(table.nextRetryAt),
}));

export const federationFileQueue = sqliteTable('federation_file_queue', {
  id: text('id').primaryKey(),
  peerOrigin: text('peer_origin').notNull(),
  dmMessageId: text('dm_message_id').notNull(),
  sourceUrl: text('source_url').notNull(),
  targetFilename: text('target_filename'),
  originalName: text('original_name').notNull(),
  mimetype: text('mimetype').notNull(),
  size: integer('size').notNull(),
  status: text('status').notNull().default('pending'),
  rejectionReason: text('rejection_reason'),
  attempts: integer('attempts').default(0),
  nextRetryAt: integer('next_retry_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const federationMutationLog = sqliteTable('federation_mutation_log', {
  id: text('id').primaryKey(),
  entityId: text('entity_id').notNull(),
  contextId: text('context_id').notNull(),
  contextType: text('context_type').notNull().default('dm'),
  mutationType: text('mutation_type').notNull(),
  mutatedAt: integer('mutated_at').notNull(),
  payload: text('payload'),
}, (table) => ({
  timeIdx: index('idx_mutation_log_time').on(table.mutatedAt),
}));

export const userFederationRegistry = sqliteTable('user_federation_registry', {
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  origin: text('origin').notNull(),
  label: text('label').notNull().default(''),
  username: text('username').notNull().default(''),
  remoteUserId: text('remote_user_id').notNull().default(''),
  status: text('status').notNull().default('connected'),
  addedAt: integer('added_at').notNull(),
  lastConnectedAt: integer('last_connected_at'),
  disconnectedAt: integer('disconnected_at'),
  errorMessage: text('error_message'),
}, (table) => ({
  pk: primaryKey({ columns: [table.userId, table.origin] }),
}));

// Per-remote credential this user's client presents when registering or logging
// in as itself on ANOTHER instance. Home-instance-only state: the row is written
// and read exclusively by the account's own home instance, is never federated,
// and never leaves the home server except to the account's authenticated client.
//
// Why it exists: the client used to reuse the account's home password verbatim
// for every remote it connected to, handing a reusable home credential to every
// remote operator. Each remote now gets its own high-entropy secret with no
// relationship to the home password or to any other remote's secret.
//
// `provisionedAt` is the migration marker: NULL means the remote account may
// still be carrying a credential this instance did not issue (a pre-existing
// connection), so the client rotates it the next time it holds a live session
// there. Set once the remote account is known to use `secret`.
export const userFederationCredentials = sqliteTable('user_federation_credentials', {
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  origin: text('origin').notNull(),
  secret: text('secret').notNull(),
  createdAt: integer('created_at').notNull(),
  provisionedAt: integer('provisioned_at'),
}, (table) => ({
  pk: primaryKey({ columns: [table.userId, table.origin] }),
}));

export const inviteLinks = sqliteTable('invite_links', {
  id: text('id').primaryKey(),
  token: text('token').notNull().unique(),
  name: text('name').notNull(),
  createdBy: text('created_by').notNull().references(() => users.id),
  createdAt: integer('created_at').notNull(),
  maxUses: integer('max_uses'),
  usedCount: integer('used_count').notNull().default(0),
  expiresAt: integer('expires_at'),
  revokedAt: integer('revoked_at'),
  allowGuest: integer('allow_guest').notNull().default(0),
}, (table) => ({
  createdAtIdx: index('idx_invite_links_created_at').on(table.createdAt),
}));

export const inviteRedemptions = sqliteTable('invite_redemptions', {
  id: text('id').primaryKey(),
  inviteId: text('invite_id').notNull().references(() => inviteLinks.id, { onDelete: 'cascade' }),
  userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
  registrantUsername: text('registrant_username').notNull(),
  redeemedAt: integer('redeemed_at').notNull(),
}, (table) => ({
  inviteIdx: index('idx_invite_redemptions_invite_id').on(table.inviteId),
  userIdx: index('idx_invite_redemptions_user_id').on(table.userId),
}));

/**
 * Scheduled sessions ("Agenda"): an event on one of a space's voice channels.
 * Lives on the space's own instance, so every id here is an id on that
 * instance; `created_by` is the creator's row there (a replicated row for a
 * federated member). Cancelling sets `cancelled_at` and keeps the row.
 *
 * `reminded_soon_at` / `reminded_start_at` are the reminder scheduler's
 * at-most-once claims: a reminder is sent only by the UPDATE that moves its
 * column from NULL to a timestamp, so a restart or a second sweep never sends
 * it twice. A column is also stamped, without sending, when its reminder is no
 * longer owed (a session scheduled inside the 15-minute window gets no
 * "starting soon"; a start the server slept through by more than the grace
 * period gets no "started"). Changing `starts_at` clears both.
 * See docs/systems/spaces.md, "Scheduled sessions".
 */
export const spaceEvents = sqliteTable('space_events', {
  id: text('id').primaryKey(),
  spaceId: text('space_id').notNull().references(() => spaces.id, { onDelete: 'cascade' }),
  channelId: text('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  startsAt: integer('starts_at').notNull(),
  endsAt: integer('ends_at'),
  createdBy: text('created_by').notNull().references(() => users.id),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  cancelledAt: integer('cancelled_at'),
  remindedSoonAt: integer('reminded_soon_at'),
  remindedStartAt: integer('reminded_start_at'),
}, (table) => ({
  spaceStartsIdx: index('idx_space_events_space_id_starts_at').on(table.spaceId, table.startsAt),
  channelIdx: index('idx_space_events_channel_id').on(table.channelId),
  startsAtIdx: index('idx_space_events_starts_at').on(table.startsAt),
}));

/** One member's answer to one scheduled session; upserted on (event_id, user_id). */
export const spaceEventRsvps = sqliteTable('space_event_rsvps', {
  eventId: text('event_id').notNull().references(() => spaceEvents.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** 'going' | 'maybe' | 'declined' */
  status: text('status').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, (table) => ({
  eventUserUnique: uniqueIndex('uq_space_event_rsvps_event_id_user_id').on(table.eventId, table.userId),
  userIdx: index('idx_space_event_rsvps_user_id').on(table.userId),
}));
