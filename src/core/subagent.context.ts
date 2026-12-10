import { redactSecrets } from '../security/secret.scan';
import { getProviders } from '../engine/provider';
import type { SubAgentClaim } from './subagent.blackboard';

export interface SubAgentTeam {
  id: string;
  request: string;
}

export function teamText(value: string, limit: number): string {
  let text = value.slice(0, limit + 4096);
  for (const provider of getProviders()) {
    for (const key of (process.env[provider.apiKeyEnv] ?? '').split(',').map(value => value.trim()).filter(Boolean)) {
      text = text.replaceAll(key, '[redacted:provider-key]');
    }
  }
  return redactSecrets(text).slice(0, limit);
}

export function peerContext(claims: SubAgentClaim[], team: string, task: string, upstream = ''): string {
  const peers = claims.filter(claim => claim.teamId === team && claim.taskId !== task).slice(-6);
  const reports = peers.map(peer => ({
    scope: teamText(peer.scope, 160),
    status: peer.status,
    phase: peer.phase,
    ...(peer.memoryNote ? { savedNote: peer.memoryNote } : {}),
    ...(peer.status === 'done' && peer.result ? { report: teamText(peer.result, 420) } : {}),
  }));
  const local = reports.length ? JSON.stringify(reports) : '';
  return [local, upstream].filter(Boolean).join('\n').slice(0, 3600);
}
