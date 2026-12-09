# Custom Emoji

Images a space uploads that its members use in messages and reactions, in that space and anywhere else they write (other spaces, DMs, other instances). The Discord Nitro perk, without the paywall.

**Files**

| Package | File | Role |
|---------|------|------|
| shared | `src/customEmoji.ts` | Limits, the token format and its helpers, `SpaceEmoji`, reaction-emoji validation (`isUnicodeEmoji`, `isValidReactionEmoji`) |
| shared | `src/permissions.ts` | `MANAGE_EMOJIS = 1n << 28n` |
| server | `src/db/schema.ts`, `drizzle/0024_space_emojis.sql` | `space_emojis` table (database.md) |
| server | `src/routes/emojis.ts` | The five routes (api.md, "Custom emoji") |
| server | `src/utils/emoji.ts` | `processEmojiImage` (sharp validation and re-encode), list helpers, `emojiFilename` |
| server | `src/ws/events.ts`, `src/routes/federation/events/dmMessages.ts` | Reaction emoji validation, local and relayed |
| web | `src/stores/emojiStore.ts` | The user's emoji per origin, id/name lookups |
| web | `src/utils/customEmojiTokens.ts` | The token scan (split, replace, to text), jumbo rule, composer conversion |
| web | `src/utils/composeCustomEmoji.ts` | Composer glue: conversion on send, picker insertion text |
| web | `src/components/chat/CustomEmoji.tsx` | The inline image, with the `:name:` fallback |
| web | `src/components/modals/spaceSettingsPanels/EmojiPanel.tsx` | Space Settings > Emoji (lazy) |

## Limits

| Constant | Value |
|----------|-------|
| `EMOJI_MAX_PER_SPACE` | 200 |
| `EMOJI_MAX_FILE_BYTES` | 512 KiB (source file) |
| `EMOJI_NAME_MIN_LENGTH` / `MAX` | 2 / 32, `[A-Za-z0-9_]` only, unique per space ignoring case |
| `EMOJI_IMAGE_SIZE` | 128: stored images fit inside 128×128, aspect kept, never enlarged |
| Formats | PNG, GIF, WebP, JPEG, detected from the bytes. Stored as WebP; multi-frame GIF/WebP stay animated |

## Token format

An emoji in text is Discord's token: `<:name:id>` for a still image, `<a:name:id>` for an animated one. `id` is the emoji's snowflake on its space's instance (1–20 digits). The token is plain message text: the server stores and relays it as written, and only the client turns it into an image. A reaction stores the token as its emoji string.

Helpers in `@backspace/shared`: `formatCustomEmoji(ref)`, `parseCustomEmojiToken(token)` (whole string, else null), `parseCustomEmojiTokens(text)` (every token with its index), `CUSTOM_EMOJI_TOKEN_REGEX` (global; groups 1 = `a` or empty, 2 = name, 3 = id) and `customEmojiTokenPattern()` for a fresh instance, `CUSTOM_EMOJI_TOKEN_SOURCE` for scanners that combine it with other alternatives, `isValidEmojiName(name)`.

The name in a token is only what the writer saw; the client draws the emoji by id and labels it with its *current* name, so a rename shows everywhere at once. The token keeps the old name, which is what an unknown emoji falls back to.

## Server

**Routes** (api.md, "Custom emoji"): list for members, create/rename/delete with `MANAGE_EMOJIS`, and `GET /api/users/@me/emojis` (every emoji of every space the caller is in on this instance). Checks on create, in order: space exists, permission, name valid, name free (`409`), room left, attachment given, owned and unlinked, size, then sharp. The insert transaction re-checks the count; the unique index `(space_id, lower(name))` backs the name check under races.

**Storage** (uploads.md, "Custom Emoji Upload Lifecycle"): the re-encoded image is a new file, `emoji-<id>.webp`; the original upload and its attachment row are removed. The storage janitor counts `space_emojis.filename` as a profile-style reference, so emoji files survive the orphan sweep. Deleting the space deletes its emoji rows and files.

**Events** (websocket.md, "Custom emoji"): `space_emoji_created` / `_updated` / `_deleted`, sent to the space.

**Reactions**: `reaction_add` accepts `isValidReactionEmoji`: one Unicode emoji (pictographs with their joiners, selectors, modifiers and keycaps, at most 32 code units; digits and letters refused) or one well-formed token. The token's emoji need not exist on this instance, because it may belong to a space of another instance the reactor is in. Anything else is dropped. The same rule guards relayed reactions (`processReactionAddEvent` → terminal `invalid_emoji`, federation.md). `reaction_remove` is not validated, so rows stored before the rule can still be removed.

**Super reactions**: any reaction emoji, Unicode or token, can be added as a super reaction (`reaction_add` with `burst: true`; websocket.md). A user holds one reaction per emoji per message: a super add upgrades a normal one, a normal add over a super one is a no-op, and a remove deletes whichever exists. Shared helpers live in `shared/src/reactions.ts`: `groupReactions` (one pill per emoji **and** kind, in first-seen order), `applyReactionAdded`, `isSuperReaction` (a missing flag is normal) and `SuperReactionCooldown` (20 back to back, refilling one per 30 s). Entry points on the client: the sparkle button in the message hover toolbar, the "Super reaction" switch at the top of the reaction picker (`EmojiPicker superReaction`, never shown in the composer picker), and "Add super reaction" in the message context menu (also the mobile long-press menu). Clicking a super pill toggles your super reaction.

**Super pill and burst**: `ReactionPill burst` adds `.reaction-pill-super` (gradient ring, sparkle after the count, "Super reaction" in the tooltip and the screen-reader label). `chatStore.onReactionAdded` announces each realtime super reaction on `utils/superReactionBursts.ts` (a 1.5 s TTL lets a pill that mounts after the store update still claim it); history never announces, so loaded reactions never animate. The pill then lazy-imports `components/chat/superReactionBurst.ts` and plays a ~1.2 s burst (ring flash plus 8–14 copies of the emoji flying out) in a fixed, pointer-transparent overlay; hovering a super pill plays a gentle 5–6 particle burst, at most once per 1.5 s. Both are skipped under reduced motion (`isMotionReduced`: the system setting or `data-motion="reduced"`), checked before the import and again in the chunk. Over the rate limit the server sends `reaction_refused` and the client toasts `errors:super_reaction_rate_limited`.

## Federation

An emoji lives on its space's instance; nothing about emoji is relayed between instances. What travels is the token, inside message text and reactions, which already federate. A reader resolves a token against the emoji of every instance *they* are connected to, so:

- a member of the emoji's space (on any instance) sees the image, fetched from the space's own instance (`getApiForOrigin(origin).uploads.url(filename)`);
- anyone else sees `:name:`.

Using an emoji from a space on instance A in a DM or space on instance B works the same way. Because a token does not say which instance issued its id, lookups go by id across all origins, home first.

## Client

**Store** (`emojiStore`): `byOrigin[origin] = { status, emojis, spaceIds }`.

- On every `ready` from an origin: `loadOrigin(origin, spaceIds)` (one `GET /users/@me/emojis`), started before the ready's spaces land.
- `space_emoji_*` events: `upsertEmoji` / `removeEmoji` under the sending origin. Events for an origin never loaded are ignored (its next load brings them).
- Space membership changes (a `useSpaceStore` subscription started from the first `ready`, since spaceStore is not initialised when `useWebSocket` first loads): `syncSpaces` drops the emoji of spaces left and fetches `GET /spaces/:id/emojis` for spaces joined.
- `disconnectFromOrigin` (the user leaves an instance or logs out) calls `clearOrigin`. A socket that merely drops and reconnects keeps its list, so messages keep their images in between.
- `getEmojiIndex(byOrigin)` builds `byId` and `byName` once per state snapshot; `resolveCustomEmoji(id)`, `findCustomEmojiByName(name)` (exactly one match, case-sensitive, else null) and the `useResolvedCustomEmoji(id)` hook read it.

**Rendering**: every reader goes through the one scan in `utils/customEmojiTokens.ts`, which matches code spans first, so tokens in inline code and fenced blocks stay literal.

- `MarkdownRenderer` rewrites each token to a `customemoji://<id>/<a|s>/<name>` link before parsing (as it does mentions), whitelists the scheme in `urlTransform` and draws `<CustomEmoji>` in the `a` override.
- `InlineMessageText` (reply previews) and `highlightMatch` (search results) split on the same scan.
- `NotificationController` writes tokens as `:name:` (`customEmojiTokensToText`).
- `ReactionPill` draws a token reaction (pill and tooltip) as the image.
- `<CustomEmoji>` is an `img.custom-emoji` (1.375em square, `alt`/`title` `:name:`, `draggable=false`, `loading=lazy`). An unknown id or a failed image shows the token's `:name:` text.

**Jumbo**: `isJumboEmojiContent` is true when a message is only tokens, Unicode emoji and resolvable `:shortcodes:`, separated by whitespace, 1–27 in all, with no code. `Message` then adds `.emoji-jumbo` to the content: Unicode emoji at 2.75rem, custom emoji at 48px (`globals.css`).

**Picker**: `EmojiPicker includeCustom` (composer and reaction pickers; not the soundboard's, whose value must be Unicode) passes one emoji-mart custom category per space (the current space first, the space's icon as the nav icon) and maps a custom pick back to its token. emoji-mart quirks it works around: the `categories` prop is filtered against the list built on the picker's first run, which never contains later custom categories, so it is omitted when custom emoji are passed (custom categories then follow the Unicode ones); emoji-mart adds custom emoji to the shared `@emoji-mart/data` object, so `utils/emojiShortcodes.ts` skips entries without a native character, and `exceptEmojis` hides custom emoji the user no longer has from the frequent row.

**Composer**: a picked custom emoji is inserted as `:name:` when that name is the user's only emoji of the name and not a Unicode shortcode, else as its token. On send (new messages, messages with attachments and edits) `withCustomEmojiTokens` turns every `:name:` naming exactly one of the user's emoji into its token. It leaves alone: Unicode shortcode names (they render as that emoji), unknown or ambiguous names, code, URLs, existing tokens, names glued to a letter or digit, and a `\:`-escaped colon. If the tokens would push the text past `MAX_MESSAGE_LENGTH`, the text is sent as typed. There is no shortcode autocomplete.

**Settings**: Space Settings > Emoji (`EmojiPanel`, lazy like the other panels) is shown to every member. It shows the grid, `n / 200` and each emoji's name. With `MANAGE_EMOJIS` it also shows the upload form (client checks type and size, derives a name from the file name, shows a preview, checks the name rules and case-insensitive clashes), rename in place (Enter or blur saves, Escape reverts) and delete with a confirm click. Uploads go to the space's own instance through the transfer store, like soundboard sounds.

## Permissions

`MANAGE_EMOJIS` (bit 28, permissions.md): space-wide, not in the @everyone defaults. Using emoji needs nothing beyond being able to write or react where you are; listing a space's emoji needs membership.

## Known limits

- A reader who is not in the emoji's space sees `:name:`, as on Discord for emoji from servers you are not in.
- An emoji deleted after use leaves its tokens showing `:name:`; reactions with it keep their count under that text.
- Two instances can in principle issue the same snowflake; lookups prefer home, then origins in sorted order.
