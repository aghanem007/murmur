import { createHash } from 'node:crypto';

/**
 * Generate a deterministic v5-shaped UUID for a wave-run-scoped action.
 *
 * @param {string} waveRunId - The wave run identifier (scopes the key)
 * @param {string} agentId - The agent performing the action
 * @param {string} kind - The action kind (reply, topic, vote, skip)
 * @param {string} targetKey - The target identifier or semantic key (e.g., 'originate', 'none')
 * @returns {string} A v5-shaped UUID (sha1-based with version nibble 5 and RFC-4122 variant)
 */
export function actionKeyFor(waveRunId, agentId, kind, targetKey) {
  const h = createHash('sha1').update(`${waveRunId}:${agentId}:${kind}:${targetKey}`).digest('hex');
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-${variant}${h.slice(17,20)}-${h.slice(20,32)}`;
}
