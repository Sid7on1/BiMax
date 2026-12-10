import React, { useEffect, useState } from 'react';
import { AudioLines, Play } from 'lucide-react';
import { Button } from './ui/button';
import type { VoiceSettingsView } from '../../../preload/index';

/**
 * Settings → Voice (backlog N7): the voice talk mode speaks with, and how fast. "Automatic" is the best voice
 * installed for the Mac's language. Only Premium and Enhanced voices sound natural; when none is installed, the
 * page says where to download one.
 */
const QUALITY = { premium: 'Premium', enhanced: 'Enhanced', default: 'Basic' } as const;
const speed = (rate: number): string => (rate === 1 ? 'Normal' : `${rate}×`);

export function VoiceSettings(): React.ReactElement {
  const [view, setView] = useState<VoiceSettingsView | null | undefined>(undefined);
  const [voice, setVoice] = useState('');
  const [rate, setRate] = useState(1);
  const [updates, setUpdates] = useState(false);
  const [barge, setBarge] = useState(false);
  const [saving, setSaving] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    void window.bimax.voice.voices().then((value) => {
      setView(value);
      if (value) { setVoice(value.chosen); setRate(value.rate); setUpdates(value.speakUpdates); setBarge(value.bargeIn); }
    }).catch(() => setView(null));
  }, []);

  async function choose(nextVoice: string, nextRate: number): Promise<void> {
    setSaving(true);
    setError('');
    try {
      if (!await window.bimax.voice.choose(nextVoice, nextRate)) throw new Error('Voice selection could not be saved.');
      setVoice(nextVoice);
      setRate(nextRate);
    } catch {
      setError('Voice selection could not be saved. Try again.');
    } finally {
      setSaving(false);
    }
  }

  async function preview(): Promise<void> {
    setPreviewing(true);
    setError('');
    try {
      if (!await window.bimax.voice.preview(voice, rate)) throw new Error('Preview was unavailable.');
    } catch {
      setError('Voice preview is unavailable. Try again.');
    } finally {
      setPreviewing(false);
    }
  }

  if (view === undefined) return <p role="status" className="settings-message">Reading the voices installed on this Mac…</p>;
  if (!view || !view.voices.length) return <p role="status" className="settings-message">
    Installed voices could not be listed. Talk mode uses the Mac’s default voice.
  </p>;

  const automatic = view.voices.find(candidate => candidate.id === view.automatic);
  const selected = view.voices.find(candidate => candidate.id === voice) ?? automatic;
  return <>
    <section className="settings-capability-hero" aria-label="Voice preview">
      <span className="settings-capability-icon" aria-hidden><AudioLines size={18} /></span>
      <div className="min-w-0 flex-1">
        <h3>{selected?.name ?? 'Automatic voice'}</h3>
        <p>{selected ? `${selected.language} · ${QUALITY[selected.quality]}` : 'Uses your Mac’s voice'} · {speed(rate)} speed</p>
      </div>
      <Button size="sm" variant="outline" disabled={saving || previewing} onClick={() => void preview()}>
        <Play size={13} aria-hidden />{previewing ? 'Starting…' : 'Preview'}
      </Button>
    </section>
    {error && <p className="settings-message" role="alert">{error}</p>}
    <section className="settings-section" aria-label="Speech">
      <h3>Speech</h3>
      <div className="settings-panel">
        <label className="settings-row">
          <span className="settings-row-copy"><strong>Voice</strong><span className="settings-row-description">Choose from voices installed on this Mac.</span></span>
          <select aria-label="Voice" value={voice} disabled={saving} onChange={event => void choose(event.target.value, rate)}
            className="settings-select settings-select--native">
            <option value="">Automatic</option>
            {view.voices.map(candidate => <option key={candidate.id} value={candidate.id}>
              {candidate.name} · {candidate.language} · {QUALITY[candidate.quality]}
            </option>)}
          </select>
        </label>
        <div className="settings-row flex-wrap">
          <div className="settings-row-copy"><strong id="voice-speed-label">Speaking speed</strong></div>
          <div className="settings-voice-speeds" role="radiogroup" aria-labelledby="voice-speed-label">
            {view.rates.map(value => <label key={value}>
              <input className="sr-only" type="radio" name="settings-voice-speed" disabled={saving}
                value={value} checked={rate === value} onChange={() => void choose(voice, value)} />
              <span>{speed(value)}</span>
            </label>)}
          </div>
        </div>
      </div>
    </section>
    <section className="settings-section" aria-label="Spoken behavior">
      <h3>Spoken behavior</h3>
      <div className="settings-panel">
        <label className="settings-row">
          <span className="settings-row-copy">
            <strong>Speak when a task finishes</strong><span className="settings-row-description">Announce the result of tasks you’re not currently viewing.</span>
          </span>
          <input type="checkbox" aria-label="Speak when a task finishes" checked={updates}
            onChange={event => {
              const checked = event.target.checked;
              setUpdates(checked);
              void window.bimax.voice.speakUpdates(checked).catch(() => setError('Could not save spoken updates.'));
            }} />
        </label>
        <label className="settings-row">
          <span className="settings-row-copy">
            <strong>Interrupt by speaking</strong><span className="settings-row-description">Experimental. Takes effect the next time you start talk mode.</span>
          </span>
          <input type="checkbox" aria-label="Interrupt by speaking" checked={barge} onChange={event => {
            const checked = event.target.checked;
            setBarge(checked);
            void window.bimax.voice.bargeIn(checked).catch(() => setError('Could not save voice interruptions.'));
          }} />
        </label>
      </div>
    </section>
    {view.onlyBasic && <p className="settings-message">
      Only basic voices are installed. Add Premium or Enhanced voices in System Settings → Accessibility → Spoken Content.
    </p>}
  </>;
}
