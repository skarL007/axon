import { useEffect, useState } from 'react';
import { getElectronAPI, isElectron } from '../platform/platform';

/**
 * Whether this desktop app controls a server on the same PC (a valid
 * `local-server.json` exists in the app's data folder). Always false in a
 * browser and in a desktop app too old to have the bridge.
 *
 * Only "no configuration" counts as not configured: when the check itself fails
 * (WSL missing, Docker down) a configuration exists, and the tab has to stay so
 * the owner can see the failure and fix it from there.
 */
export function useLocalServerConfigured(): boolean {
  const [configured, setConfigured] = useState(false);

  useEffect(() => {
    if (!isElectron()) return undefined;
    const bridge = getElectronAPI()?.localServer;
    if (!bridge) return undefined;
    let cancelled = false;
    bridge
      .getStatus()
      .then((result) => {
        if (!cancelled) setConfigured(result.ok ? result.value.configured : result.error.code !== 'not_configured');
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  return configured;
}
