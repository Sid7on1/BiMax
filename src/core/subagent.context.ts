import { redactSecrets } from '../security/secret.scan';
import { getProviders } from '../engine/provider';
import type { SubAgentClaim } from './subagent.blackboard';

export interface SubAgentTeam {
  id: string;
  request: string;
}

export const PEER_CONTEXT_CHARS = 3600;

function excerpt(text: string, limit: number): string {
  if (text.length <= limit) return text;
  if (limit < 3) return text.slice(0, limit);
  const end = Math.floor((limit - 1) / 2);
  return text.slice(0, limit - end - 1) + '…' + text.slice(-end);
}

export function teamText(value: string, limit: number, keepEnd = false): string {
  let text = keepEnd ? value : value.slice(0, limit + 4096);
  for (const provider of getProviders()) {
    for (const key of (process.env[provider.apiKeyEnv] ?? '').split(',').map(value => value.trim()).filter(Boolean)) {
      text = text.replaceAll(key, '[redacted:provider-key]');
    }
  }
  const safe = redactSecrets(text);
  return keepEnd ? excerpt(safe, limit) : safe.slice(0, limit);
}

type Peer = Pick<SubAgentClaim, 'scope' | 'status' | 'phase'> & { savedNote?: string; report?: string; notice?:string };

// One array per level of delegation. Budget the encoded message, including
// escapes. Shrink optional fields across peers before dropping any assignment.
function pack(layers: Peer[][]): string {
  for (const scale of [1, 2, 4, 8, 16, 32]) {
    const text = layers.map(layer => JSON.stringify(layer.map(peer => ({
      scope: excerpt(peer.scope, Math.floor(160 / scale)),
      status: peer.status,
      phase: peer.phase,
      savedNote: peer.savedNote && excerpt(peer.savedNote, Math.floor(320 / scale)),
      notice: peer.notice && excerpt(peer.notice, Math.floor(300 / scale)),
      report: peer.report && excerpt(peer.report, Math.floor(420 / scale)),
    })))).join('\n');
    if (text.length <= PEER_CONTEXT_CHARS) return text;
  }
  // Only possible with many nested levels. Keep the nearest teams first.
  return pack(layers.slice(0, -1));
}

export function peerContext(claims: SubAgentClaim[], team: string, task: string, upstream = ''): string {
  const peers = claims.filter(claim => claim.teamId === team && claim.taskId !== task).reverse()
    .sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running')
      || (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt))
    .slice(0, 6);
  const reports = peers.map(peer => ({
    scope: teamText(peer.scope, 160),
    status: peer.status,
    phase: peer.phase,
    savedNote: peer.memoryNote ? teamText(peer.memoryNote, 320) : undefined,
    notice: teamText([
      peer.status==='failed' ? 'Blocked: '+(peer.error || 'worker stopped').slice(0,140) : peer.notice?.slice(0,180),
      peer.dependencies?.length ? 'Depends on '+peer.dependencies.join(', ') : '',
    ].filter(Boolean).join(' · '),300) || undefined,
    report: peer.status === 'done' && peer.result ? teamText(peer.result, 420, true) : undefined,
  }));
  const layers: Peer[][] = reports.length ? [reports] : [];
  if (upstream && upstream.length <= PEER_CONTEXT_CHARS) {
    for (const line of upstream.split('\n')) {
      try {
        const peers = JSON.parse(line);
        if (Array.isArray(peers) && peers.length && peers.every(p => typeof p?.scope === 'string' &&
          typeof p.status === 'string' && typeof p.phase === 'string' &&
          (p.notice === undefined || typeof p.notice === 'string') &&
          (p.savedNote === undefined || typeof p.savedNote === 'string') &&
          (p.report === undefined || typeof p.report === 'string'))) layers.push(peers);
      } catch { /* Ignore invalid IPC records. */ }
    }
  }
  return pack(layers);
}
