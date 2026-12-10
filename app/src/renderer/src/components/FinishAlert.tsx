import React, { useState } from 'react';
import { PROJECT_FINISH_ALERT } from '../../../shared/welcome';
import { Button } from './ui/button';

export function FinishAlert({ id }: { id: string }): React.ReactElement | null {
  const [status, setStatus] = useState<'ready' | 'sending' | 'enabled' | 'failed'>('ready');
  if (!window.bimax.welcome) return null;
  async function enable(): Promise<void> {
    setStatus('sending');
    const enabled = await window.bimax.welcome.finishAlert(id).catch(() => false);
    setStatus(enabled ? 'enabled' : 'failed');
  }
  return <details className="mt-2 text-xs text-dim">
    <summary className="cursor-pointer">Completion alert</summary>
    <div className="mt-2 space-y-2 [overflow-wrap:anywhere]">
      <p>The Mac can show one alert for this run if you’re away from its chat.</p>
      <p><strong className="text-ink">Bimax</strong><br />{PROJECT_FINISH_ALERT.passed}</p>
      <p>Other possible results are “{PROJECT_FINISH_ALERT.completed}” or “{PROJECT_FINISH_ALERT.incomplete}.”</p>
      {status === 'enabled' ? <p role="status">Alert enabled for this run.</p> :
        <Button variant="outline" size="sm" disabled={status === 'sending'} onClick={() => void enable()}>Notify me for this run</Button>}
      {status === 'failed' && <p role="alert">The alert is unavailable. Check the result in Workspace.</p>}
    </div>
  </details>;
}
