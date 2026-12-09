import i18n from '../i18n';

/**
 * Builds a user-facing toast message from a `dm_call_undeliverable` event.
 *
 * Copy is phase-aware:
 * - `start`: call-start delivery; terminal means the ring was destroyed, non-terminal
 *   means the call continues for other reachable recipients.
 * - `accept`: the acceptor's B→host relay failed; terminal means their optimistic
 *   active-call state was rolled back.
 * - `reject`: the rejector's relay to the host failed; state was already cleared
 *   locally, so non-terminal info toast only.
 * - `end`: the ender's relay to the host failed; state was already cleared locally.
 * - `host_unreachable`: the call was terminated by the sentinel worker because the
 *   host peer became permanently unreachable. Always terminal. A single failure entry
 *   is expected; multiple fall back to a generic line.
 *
 * Extracted from `useWebSocket.ts` so it can be unit-tested without pulling in
 * the full WS handler graph (livekit / audio deps). The copy lives in the
 * `voice:callUndeliverable` catalog and is read when the toast is built.
 */
export function buildCallUndeliverableToast(
  failures: Array<{ reason: string; peerOrigin?: string; peerLabel?: string }>,
  terminal: boolean,
  phase: 'start' | 'accept' | 'reject' | 'end' | 'host_unreachable' = 'start',
): string {
  const primary = failures[0];
  const labelFor = (f: { peerLabel?: string; peerOrigin?: string }) =>
    f.peerLabel ?? f.peerOrigin?.replace(/^https?:\/\//, '') ?? i18n.t('voice:callUndeliverable.remoteInstance');
  const hostInstance = () => i18n.t('voice:callUndeliverable.hostInstance');
  const labelList = () => failures.map(labelFor).join(', ');

  if (phase === 'accept' && terminal) {
    const label = primary ? labelFor(primary) : hostInstance();
    return i18n.t('voice:callUndeliverable.acceptDropped', { label });
  }

  if (phase === 'reject') {
    return i18n.t('voice:callUndeliverable.rejectNotDelivered', { labels: labelList() || hostInstance() });
  }

  if (phase === 'end') {
    return i18n.t('voice:callUndeliverable.endNotDelivered', { labels: labelList() || hostInstance() });
  }

  // host_unreachable: call terminated because the host peer became unreachable.
  // Terminal is always true in this phase. A single failure entry is expected;
  // zero or multiple fall back to a generic line.
  if (phase === 'host_unreachable') {
    const [f] = failures;
    if (!f || failures.length !== 1) {
      return i18n.t('voice:callUndeliverable.hostUnreachableGeneric');
    }
    const label = f.peerLabel || f.peerOrigin?.replace(/^https?:\/\//, '') || hostInstance();
    if (f.reason === 'peer_rejected') {
      return i18n.t('voice:callUndeliverable.hostNoLongerPeered', { label });
    }
    return i18n.t('voice:callUndeliverable.hostUnreachable', { label });
  }

  // phase === 'start' (default + legacy)
  if (!terminal) {
    return i18n.t('voice:callUndeliverable.someUnreachable', { labels: labelList() });
  }
  if (failures.length > 1) {
    return i18n.t('voice:callUndeliverable.manyUnreachable', { count: failures.length, labels: labelList() });
  }
  if (!primary) return i18n.t('voice:callUndeliverable.notPlaced');

  const label = labelFor(primary);
  switch (primary.reason) {
    case 'peer_rejected':
      return i18n.t('voice:callUndeliverable.peerRejected', { label });
    case 'peer_awaiting_approval':
      return i18n.t('voice:callUndeliverable.awaitingApproval', { label });
    case 'peer_transient_failure':
      return i18n.t('voice:callUndeliverable.transient', { label });
    case 'livekit_unavailable':
      return i18n.t('voice:callUndeliverable.voiceUnavailable');
    case 'no_recipient':
      return i18n.t('voice:callUndeliverable.noRecipient', { label });
    default:
      return i18n.t('voice:callUndeliverable.placeFailed', { label });
  }
}
