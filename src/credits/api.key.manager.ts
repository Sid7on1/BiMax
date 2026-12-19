import { Logger } from '../utils';
import { waitWithSignal } from '../utils/request.deadline';
import { Mutex } from 'async-mutex';
import { KeyUsage, KeyUsageStore, RPM_WINDOW_MS, keyId, resolveKeyUsageStore } from './key.usage.ledger';

export const MAX_KEY_WAIT_MS = 120_000;

export interface KeyConfig {
  keyStr: string;
  model?: string;
  baseURL?: string;
  provider?: string;
  label?: string;
  /**
   * The provider's per-key request limit, per minute, shared by every engine on the Mac (0 or
   * absent = no known limit; the pool then learns only from 429s).
   */
  rpm?: number;
}

export interface KeyState extends KeyConfig {
  /** Ledger identity: a hash prefix, never the key. */
  id: string;
  /** Starts this process handed out inside the window — the pacing used when the shared ledger is unusable. */
  local_starts: number[];
  cooldown_until: number;
  consecutive_429: number;
  consecutive_403: number;
  consecutive_401: number;
  total_ok: number;
  total_fail: number;
  last_used: number;
  // Latency health (NIM free-tier keys get server-side queued INDIVIDUALLY — one key answers in
  // 1s while a sibling takes 40s or hangs, so rotation must be latency-aware, not blind RR).
  ewma_first_ms: number; // time-to-first-token EWMA; 0 = no data yet
  hang_strikes: number;  // consecutive first-token timeouts — benched with growing cooldowns
}

export interface KeyResult {
  keyStr: string | null;
  model: string | null;
  baseURL: string | null;
  provider: string | null;
  idx: number | null;
  waitTimeSecs: number;
}

export interface ApiKeyManagerOptions {
  /** Shared per-key request ledger. Defaults to the machine-wide file (see key.usage.ledger.ts). */
  store?: KeyUsageStore;
  /** Clock, epoch ms. Injected by tests. */
  now?: () => number;
  /** A sibling worker's preferred slot, selected from the active provider's pool. */
  preferredKeyId?: string;
}

type PrefixHint = { at: number; input: number; reusable: number; anchor: number };

export class ApiKeyManager {
  private keyStates: KeyState[] = [];
  private keyRR: number = 0;
  // Keep only hashed key IDs. A thread can reuse a healthy route across a
  // follow-up without inheriting the previous turn's throttle or retry state.
  private prefixKeys = new WeakMap<object, Map<string, PrefixHint>>();
  private readonly scopes = new WeakMap<object, object>();

  bindPrefixScope(turn: object, scope: object): void {
    this.scopes.set(turn, scope);
  }

  // A temporary rotation need not invalidate a different route's cached
  // history. Bound entries by the configured pool and never keep prompts.
  private prefixes(turn: object) {
    const scope = this.scopes.get(turn) ?? turn;
    const hints = this.prefixKeys.get(scope) ?? new Map<string, PrefixHint>();
    const now = this.clock();
    for (const [id, hint] of hints) if (now - hint.at >= 300_000) hints.delete(id);
    this.prefixKeys.set(scope, hints);
    return hints;
  }

  private throttled = new WeakMap<object, { tried: Set<string>; peers: Set<string>; attempts: number }>();

  // Route failures affect selection only, never the retry or quota budget.
  private failedRoutes = new WeakMap<object, Set<string>>();

  noteRouteFailure(turn: object, key: KeyResult): void {
    const state = key.idx === null ? undefined : this.keyStates[key.idx];
    if (!state || key.keyStr !== state.keyStr) return;
    this.prefixes(turn).delete(state.id);
    const failures = this.failedRoutes.get(turn) ?? new Set<string>();
    failures.add(state.id);
    this.failedRoutes.set(turn, failures);
  }

  // A cooldown can expire during Retry-After. Keep that key behind
  // untried siblings for this exchange, even if it had a warm prefix.
  noteThrottle(turn: object, key: KeyResult): number {
    const state = key.idx === null ? undefined : this.keyStates[key.idx];
    if (!state || state.keyStr !== key.keyStr) return 0;
    this.prefixes(turn).delete(state.id);
    const prior = this.throttled.get(turn);
    const tried = prior?.tried ?? new Set<string>();
    const attempts = (prior?.attempts ?? 0) + 1;
    tried.add(state.id);
    const peers = this.keyStates.filter(k => k.provider === state.provider &&
      k.model === state.model && k.baseURL === state.baseURL).map(k => k.id);
    this.throttled.set(turn, { tried, peers: new Set(peers), attempts });
    // A sibling can hold the only untried key. Reusing a free slot then
    // must not count as trying that sibling. Allow at most one extra pass,
    // still subject to the turn's wait budget and every key's own cooldown.
    const retries = peers.length - 1;
    return peers.some(id => !tried.has(id)) ? retries + Math.min(retries, attempts - tried.size) : 0;
  }

  poolExhausted(turn: object): boolean {
    const state = this.throttled.get(turn);
    return !!state && state.peers.size > 1 && [...state.peers].every(id => state.tried.has(id));
  }

  rememberPrefix(turn: object, key: KeyResult, input: number, cached: number | undefined): void {
    this.throttled.delete(turn);
    this.failedRoutes.delete(turn);
    const scope = this.scopes.get(turn);
    const state = key.idx === null ? undefined : this.keyStates[key.idx];
    if (!state || key.keyStr !== state.keyStr) return;
    const hints = this.prefixes(turn);
    const prior = hints.get(state.id);
    hints.delete(state.id);
    if (cached === undefined || !(input > 0 && cached >= 0 && cached <= input)) return;
    // A first request cannot hit its own prefix. Give that route one opportunity
    // to reuse it. Compare with the previous size when a large tool result lands.
    const cold = scope && !prior;
    // Compaction rewrites old observations, even when the original prompt
    // still hits. Compare against the smallest request on this warm route
    // instead of requiring the latest (possibly very large) prefix again.
    const anchor = prior ? Math.min(prior.anchor, input) : input;
    if (cold || cached > anchor / 2) {
      hints.set(state.id, { input, anchor, reusable: cold ? 0 : cached, at: this.clock() });
    }
  }
  private readonly store: KeyUsageStore;
  private readonly clock: () => number;
  private readonly preferredKeyId?: string;
  // Optional aggregate ceiling for keys sharing a quota. Per-key limits still apply.
  private readonly poolRpm = Math.floor(Number(process.env.BIMAX_POOL_RPM));

  private readonly KEY_COOLDOWN_BASE = 2.0;
  private readonly KEY_COOLDOWN_MAX = 60.0;
  private readonly KEY_COOLDOWN_JITTER = 1.0;
  // RPM pacing: with SEVERAL keys in the pool, avoid re-using the same key within this window when
  // a colder sibling is available — a burst of calls then fans out across the whole pool instead of
  // hammering one key into its per-key RPM limit and eating a 429 + cooldown. With a single key this
  // never applies (nothing to prefer), so solo setups see zero added latency. Seconds.
  private readonly MIN_REUSE_SECS = Math.max(0, (parseInt(process.env.BIMAX_KEY_MIN_INTERVAL_MS || '1100', 10) || 0) / 1000);

  constructor(keys: KeyConfig[], options: ApiKeyManagerOptions = {}) {
    this.store = options.store ?? resolveKeyUsageStore();
    this.clock = options.now ?? Date.now;
    this.preferredKeyId = options.preferredKeyId;
    this.setKeys(keys);
  }

  /**
   * Replace the key pool in place (e.g. after /keys adds a key mid-session — previously a new key
   * only took effect after a restart). Health state is preserved for keys that survive the rebuild,
   * so a key on 429 cooldown doesn't get a clean slate just because a sibling was added.
   */
  public setKeys(keys: KeyConfig[]): void {
    this.prefixKeys = new WeakMap();
    this.throttled = new WeakMap();
    const prior = new Map(this.keyStates.map(s => [s.keyStr, s]));
    const uniqueKeys = new Map<string, KeyConfig>();
    for (const k of keys) {
      if (!uniqueKeys.has(k.keyStr)) uniqueKeys.set(k.keyStr, k);
    }
    this.keyStates = Array.from(uniqueKeys.values()).map(k => {
      const old = prior.get(k.keyStr);
      return {
        ...k,
        id: keyId(k.keyStr),
        local_starts: old?.local_starts ?? [],
        cooldown_until: old?.cooldown_until ?? 0.0,
        consecutive_429: old?.consecutive_429 ?? 0,
        consecutive_403: old?.consecutive_403 ?? 0,
        consecutive_401: old?.consecutive_401 ?? 0,
        total_ok: old?.total_ok ?? 0,
        total_fail: old?.total_fail ?? 0,
        last_used: old?.last_used ?? 0,
        ewma_first_ms: old?.ewma_first_ms ?? 0,
        hang_strikes: old?.hang_strikes ?? 0,
      };
    });
    // Start the rotation at a random index: N parallel sub-agent workers each build their OWN
    // manager over the same pool, and a deterministic start had them all piling onto key #1.
    this.keyRR = this.keyStates.length > 0
      ? (this.keyRR || Math.floor(Math.random() * this.keyStates.length)) % this.keyStates.length
      : 0;
    const limits = Array.from(new Set(this.keyStates.map(s => s.rpm || 0)));
    const rpmNote = limits.length === 1 && limits[0] > 0 ? `, ${limits[0]} requests/min each` : '';
    Logger.info(`[ApiKeyManager] Key pool set: ${this.keyStates.length} key(s) across ${new Set(keys.map(k => k.provider || 'unknown')).size} provider(s)${rpmNote}.`);
  }

  private mutex = new Mutex();

  /**
   * The hybrid round robin. Every call walks the pool in rotation order and considers only keys
   * that are usable right now: off this process's cooldown, off any cooldown another engine
   * recorded for the key, and under the key's requests-per-minute limit counted across EVERY
   * engine on the Mac. Among those it prefers, in order:
   *   1. a key not used in the last MIN_REUSE_SECS, or the oldest start when all are warm, then
   *   2. the lowest measured time-to-first-token, weighted up by how much of its minute the key
   *      has already spent — NIM free-tier keys are queued individually server-side (1s on one
   *      key, 40s on a sibling), so blind rotation kept walking calls into the slow lane.
   * Ties go to rotation order. When no key is usable, nothing is reserved and `waitTimeSecs`
   * says when the earliest one frees; the caller waits and asks again.
   */
  public async getNextKey(options: { exclude?: number; toolTurn?: object } = {}): Promise<KeyResult> {
    return await this.mutex.runExclusive(async () => {
      if (this.keyStates.length === 0) return { keyStr: null, model: null, baseURL: null, provider: null, idx: null, waitTimeSecs: 0 };

      const nowMs = this.clock();
      let pickedIdx = -1;
      let poolReady = nowMs;
      let seen = new Map<string, KeyUsage>();
      const choose = (usage: Map<string, KeyUsage>): string | null => {
        seen = usage;
        // Compute spacing inside the ledger lock. Concurrent workers must not
        // wake together and each claim a different key for the same slot.
        poolReady = this.poolReadyAt(usage, nowMs);
        const retry = options.toolTurn && this.throttled.get(options.toolTurn);
        if (retry && options.exclude === undefined) {
          // Prefer a brief wait to racing another worker back onto a key
          // that already returned 429. Never stall behind a benched key.
          const freshAt = this.keyStates.reduce((at, key) =>
            retry.peers.has(key.id) && !retry.tried.has(key.id)
              ? Math.min(at, this.freeAt(key, usage.get(key.id), nowMs)) : at, Infinity);
          if (freshAt - nowMs <= this.KEY_COOLDOWN_BASE * 1000) poolReady = Math.max(poolReady, freshAt);
        }
        pickedIdx = poolReady > nowMs ? -1 : this.choose(usage, nowMs, options.exclude, options.toolTurn);
        return pickedIdx >= 0 ? this.keyStates[pickedIdx].id : null;
      };
      try {
        this.store.reserve(this.keyStates.map(s => s.id), nowMs, choose);
      } catch (e: any) {
        // The shared ledger is unusable (disk full, a lock held by a dead process past its stale
        // window). Pace from this process's own memory — the pre-ledger behaviour — rather than
        // refuse a turn over bookkeeping.
        Logger.warn(`[ApiKeyManager] shared key ledger unavailable (${e?.message || e}); pacing this engine alone.`);
        choose(this.localUsage(nowMs));
      }

      if (pickedIdx >= 0) {
        const state = this.keyStates[pickedIdx];
        this.keyRR = (pickedIdx + 1) % this.keyStates.length;
        state.last_used = nowMs / 1000;
        state.local_starts = state.local_starts.filter(t => nowMs - t < RPM_WINDOW_MS);
        state.local_starts.push(nowMs);
        return { keyStr: state.keyStr, model: state.model || null, baseURL: state.baseURL || null, provider: state.provider || null, idx: pickedIdx, waitTimeSecs: 0 };
      }

      // Nothing usable: report the key that frees soonest, and when. Not reserved — the caller
      // must come back, because by then a different key may be the better pick.
      let soonIdx = 0;
      let soonest = Infinity;
      for (let idx = 0; idx < this.keyStates.length; idx++) {
        const freeAt = this.freeAt(this.keyStates[idx], seen.get(this.keyStates[idx].id), nowMs);
        if (freeAt < soonest) { soonest = freeAt; soonIdx = idx; }
      }
      const s = this.keyStates[soonIdx];
      return { keyStr: s.keyStr, model: s.model || null, baseURL: s.baseURL || null, provider: s.provider || null, idx: soonIdx, waitTimeSecs: (Math.max(poolReady, soonest) - nowMs) / 1000 };
    });
  }

  /**
   * A key that is usable now, waiting — for at most `maxWaitMs` — while every key is cooling down
   * or at its per-minute limit. Each wake asks the pool again, because the key that frees first is
   * not necessarily the one to use (another engine may have taken it, or a faster one freed).
   *
   * Stops waiting early when every key has failed authentication: that can never clear by itself.
   * Past the budget the returned key is only a wait estimate, never permission to dispatch.
   */
  public async acquire(options: {
    toolTurn?: object;
    maxWaitMs?: number;
    signal?: AbortSignal;
    sleep?: (ms: number) => Promise<void>;
    onWait?: (waitSecs: number) => void;
  } = {}): Promise<KeyResult> {
    options.signal?.throwIfAborted();
    const maxWaitMs = options.maxWaitMs ?? MAX_KEY_WAIT_MS;
    const sleep = options.sleep ?? (options.signal
      ? (ms: number) => waitWithSignal(ms, options.signal!)
      : (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
    const started = this.clock();
    const selection = options.toolTurn ? { toolTurn: options.toolTurn } : undefined;
    let kr = await this.getNextKey(selection);
    options.signal?.throwIfAborted();
    while (kr.keyStr && kr.waitTimeSecs > 0 && !this.allKeysAuthDead()) {
      const remaining = maxWaitMs - (this.clock() - started);
      if (remaining <= 0) break;
      options.onWait?.(kr.waitTimeSecs);
      // Never sleep less than a beat: a slot that frees "in 0.001s" would otherwise spin the loop.
      await sleep(Math.min(remaining, Math.max(50, Math.ceil(kr.waitTimeSecs * 1000))));
      options.signal?.throwIfAborted();
      kr = await this.getNextKey(selection);
      options.signal?.throwIfAborted();
    }
    return kr;
  }

  /**
   * Index of the key to use now, or -1 when every key is cooling down or at its limit. `exclude` is a
   * key that must not be picked — the one a hedged request is already waiting on.
   */
  private choose(usage: Map<string, KeyUsage>, nowMs: number, exclude?: number, turn?: object): number {
    const n = this.keyStates.length;
    const now = nowMs / 1000;
    const known = this.keyStates.filter(s => s.ewma_first_ms > 0).map(s => s.ewma_first_ms).sort((a, b) => a - b);
    const median = known.length ? known[Math.floor(known.length / 2)] : 1000;
    let bestIdx = -1;
    const hints = turn && this.prefixes(turn);
    const retry = turn && this.throttled.get(turn);
    const untried = (key: KeyState) => retry?.peers.has(key.id) && !retry.tried.has(key.id);
    const preferFresh = retry && this.keyStates.some((key, idx) => idx !== exclude &&
      untried(key) && this.freeAt(key, usage.get(key.id), nowMs) <= nowMs);
    // After a slow failure another attempt can outlast its cooldown. Keep
    // a healthy equivalent ahead of that route, even if it was preferred.
    const failed = turn && this.failedRoutes.get(turn);
    const available = (key: KeyState, idx: number) => idx !== exclude &&
      (!preferFresh || untried(key)) && this.freeAt(key, usage.get(key.id), nowMs) <= nowMs;
    const hits: number[] = [];
    let bestScore = Infinity;
    let bestWarmStart = Infinity;
    let fewestWarmStarts = Infinity;
    for (let i = 0; i < n; i++) {
      const idx = (this.keyRR + i) % n;
      const state = this.keyStates[idx];
      if (!available(state, idx)) continue;
      if (failed?.has(state.id) && this.keyStates.some((other, j) =>
        other.provider === state.provider && other.model === state.model && other.baseURL === state.baseURL &&
        !failed.has(other.id) && available(other, j))) continue;
      const u = usage.get(state.id) ?? { recent: 0, cooldownUntil: 0, starts: [] };
      const rpm = state.rpm || 0;
      if (state.id === this.preferredKeyId) return idx;
      const latency = state.ewma_first_ms > 0 ? state.ewma_first_ms : median;
      const load = rpm > 0 ? u.recent / rpm : 0;
      const lastStart = Math.max(state.last_used, (u.starts.at(-1) ?? 0) / 1000);
      const warm = n > 1 && this.MIN_REUSE_SECS > 0 && now - lastStart < this.MIN_REUSE_SECS;
      const warmStart = warm ? lastStart : -Infinity;
      const recentWarmStarts = warm ? u.recent : 0;
      const score = latency * (1 + load);
      if (!warm && hints?.has(state.id)) hits.push(idx);
      if (warmStart < bestWarmStart || (warmStart === bestWarmStart && (
        recentWarmStarts < fewestWarmStarts || (recentWarmStarts === fewestWarmStarts && score < bestScore)
      ))) {
        bestWarmStart = warmStart;
        fewestWarmStarts = recentWarmStarts;
        bestScore = score;
        bestIdx = idx;
      }
    }
    // Compare expected time to first token. Discount only the prefill
    // portion using the last measured hit. Reserve at least half for
    // network and generation so a slow route cannot win on cache alone.
    if (hints && hits.length && bestIdx >= 0) {
      const best = this.keyStates[bestIdx];
      let score = best.ewma_first_ms || median;
      let newest = -Infinity;
      for (const hit of hits) {
        const cached = this.keyStates[hit];
        if (cached.provider !== best.provider || cached.model !== best.model || cached.baseURL !== best.baseURL) continue;
        const hint = hints.get(cached.id)!;
        const cost = (cached.ewma_first_ms || median) * (1 - 0.5 * hint.reusable / hint.input);
        if (cost < score || (cost === score && hint.at > newest)) {
          bestIdx = hit;
          score = cost;
          newest = hint.at;
        }
      }
    }
    return bestIdx;
  }

  /**
   * The active provider pool shares one start schedule. Healthy keys retain
   * burst capacity unless an aggregate rate was requested. During cooldown,
   * spread starts over the remaining configured capacity. The rolling per-key
   * checks below still enforce individual limits, even on a preferred worker.
   */
  private poolReadyAt(usage: Map<string, KeyUsage>, now: number): number {
    let last = -Infinity;
    for (const key of this.keyStates) {
      last = Math.max(last, usage.get(key.id)?.starts.at(-1) ?? -Infinity, key.local_starts.at(-1) ?? -Infinity);
    }
    return last + this.poolSpacingMs(now, usage);
  }

  private poolSpacingMs(now: number, usage?: Map<string, KeyUsage>): number {
    let cooling = 0;
    let limited = 0;
    let repeated = 0;
    let availableRpm = 0;
    for (const key of this.keyStates) {
      const entry = usage?.get(key.id);
      if (entry?.throttles?.length) {
        limited++;
        if (entry.throttles.length > 1) repeated++;
      }
      if ((entry?.cooldownUntil ?? 0) > now || key.cooldown_until * 1000 > now) {
        cooling++;
      } else {
        availableRpm += key.rpm && key.rpm > 0 ? key.rpm : Infinity;
      }
    }
    const ceiling = this.poolRpm > 0 ? this.poolRpm : Infinity;
    const rpm = cooling && availableRpm > 0 ? Math.min(ceiling, availableRpm) : ceiling;
    // Multiple simultaneous rejections are a shared pressure signal.
    // Schedule starts across workers under the same ledger lock, even
    // when the surviving keys have no explicit RPM configuration.
    const pressure = cooling >= 2 && availableRpm > 0 ? this.KEY_COOLDOWN_BASE * 1000 : 0;
    // Short, alternating cooldowns can let every worker burst again while
    // the same provider window is still saturated. Only sustained rejection
    // across a majority of slots slows the whole pool. The signal ages out
    // under the shared reservation lock, independently of key eligibility.
    const sustained = limited > 1 && limited * 2 > this.keyStates.length && repeated > 0;
    const spacing = sustained ? Math.ceil(RPM_WINDOW_MS / this.keyStates.length * repeated / limited) : 0;
    return Math.max(pressure, spacing, Math.ceil(RPM_WINDOW_MS / rpm));
  }

  /** Read configuration without consuming a request slot. */
  public servedDefault(served: ReadonlySet<string>): string | undefined {
    return this.keyStates.find(key => key.model && served.has(key.model))?.model;
  }

  /** Epoch ms at which this key next becomes usable. */
  private freeAt(state: KeyState, u: KeyUsage | undefined, nowMs: number): number {
    let at = Math.max(nowMs, state.cooldown_until * 1000, u?.cooldownUntil ?? 0);
    const rpm = state.rpm || 0;
    if (!u || rpm <= 0) return at;
    // The hard rolling ceiling always wins, including after an RPM reduction.
    if (u.recent >= rpm) return Math.max(at, u.starts[u.recent - rpm] + RPM_WINDOW_MS);

    // Allow a short interactive burst. If starts are running ahead of the
    // sustainable rate, spread remaining admissions up to the next expiry.
    // Include the gap to that expiry. Anchor to the last *start*, never the
    // current poll, so waiting or slow inference pays down the delay.
    const burst = Math.max(4, Math.ceil(2 * Math.sqrt(rpm)));
    if (u.recent >= burst) {
      const last = u.starts[u.recent - 1];
      const spacing = (u.starts[0] + RPM_WINDOW_MS - last) / (rpm - u.recent + 1);
      if (spacing > RPM_WINDOW_MS / rpm) at = Math.max(at, last + Math.ceil(spacing));
    }
    return at;
  }

  private localUsage(nowMs: number): Map<string, KeyUsage> {
    return new Map(this.keyStates.map(s => {
      const starts = s.local_starts.filter(t => nowMs - t < RPM_WINDOW_MS).sort((a, b) => a - b);
      return [s.id, { recent: starts.length, cooldownUntil: 0, starts }];
    }));
  }

  /** Tell every other engine on the Mac that a provider asked for this key to be left alone. */
  private shareCooldown(s: KeyState, untilSecs: number, throttled = false): void {
    try { this.store.cooldown(s.id, untilSecs * 1000, this.clock(), throttled); } catch { /* local cooldown still applies */ }
  }

  public reportKeyResult(idx: number, status: number, retryAfterSecs: number | null = null): number | undefined {
    const now = this.clock() / 1000;
    const s = this.keyStates[idx];
    if (!s) return undefined;

    // Status 0 = a transport failure (DNS, socket, connect). Do not infer
    // bad credentials. Neutral: no health counters, no cooldown. Billing
    // the machine's network to the key is how one blip snowballed into a benched pool.
    if (status === 0) return undefined;

    if (status >= 200 && status < 300) {
      s.total_ok++;
      s.consecutive_429 = 0;
      s.consecutive_403 = 0;
      s.consecutive_401 = 0;
      // A concurrent request can succeed while the provider is still asking us to wait.
      if (s.cooldown_until <= now) s.cooldown_until = 0;
      return undefined;
    }

    s.total_fail++;

    if (status === 429) {
      s.consecutive_429++;
      // Without a server deadline, space retries by at least one slot of this key's
      // configured rate. Otherwise retries consume the whole rolling window in a burst.
      const slot = s.rpm && s.rpm > 0 ? RPM_WINDOW_MS / 1000 / s.rpm : 0;
      const backoff = Math.min(this.KEY_COOLDOWN_BASE * Math.pow(2, s.consecutive_429 - 1), this.KEY_COOLDOWN_MAX);
      const cooldown = retryAfterSecs ?? Math.max(slot, backoff);
      const jitter = Math.random() * this.KEY_COOLDOWN_JITTER;
      s.cooldown_until = Math.max(s.cooldown_until, now + cooldown + jitter);
      this.shareCooldown(s, s.cooldown_until, true);
      Logger.warn(`[ApiKeyManager] KEY #${idx + 1} (${s.label || s.provider || '?'}) -> 429 cooldown ${cooldown.toFixed(1)}s`);
      // A server deadline applies to the turn. A locally estimated per-key
      // slot applies only to that key. Recheck the shared pool on wake.
      const spacing = this.poolSpacingMs(now * 1000) / 1000;
      return retryAfterSecs ?? (spacing > 0 ? Math.min(cooldown, Math.max(backoff, spacing)) : cooldown);
    } else if (status === 403) {
      s.consecutive_403++;
      s.cooldown_until = Math.max(s.cooldown_until, now + 2.0);
    } else if (status === 401) {
      s.consecutive_401++;
      s.cooldown_until = Math.max(s.cooldown_until, now + 5.0);
    } else if (status === 408) {
      s.cooldown_until = Math.max(s.cooldown_until, now + 2.0);
    } else if (status === 502 || status === 504) {
      s.cooldown_until = Math.max(s.cooldown_until, now + 2.0);
    } else if (status >= 500) {
      s.cooldown_until = Math.max(s.cooldown_until, now + 3.0);
    }
    return undefined;
  }

  /**
   * Feed back a successful call's time-to-first-token so the picker can prefer fast keys.
   * EWMA (α=0.3) smooths jitter; a success also clears the hang bench.
   */
  public reportKeyLatency(idx: number, firstTokenMs: number): void {
    const s = this.keyStates[idx];
    if (!s || !(firstTokenMs > 0)) return;
    s.ewma_first_ms = s.ewma_first_ms > 0 ? Math.round(0.7 * s.ewma_first_ms + 0.3 * firstTokenMs) : Math.round(firstTokenMs);
    s.hang_strikes = 0;
  }

  /**
   * A first-token timeout on this key — the provider is queueing/hanging it server-side. Bench it
   * with a growing cooldown (45s → 90s → 3min → capped 10min) so rotation stops feeding the dead
   * lane; a later success clears the strikes (reportKeyLatency).
   */
  public reportKeyHang(idx: number): void {
    const now = this.clock() / 1000;
    const s = this.keyStates[idx];
    if (!s) return;
    s.hang_strikes++;
    // Benching exists to steer ROTATION away from a hanging lane. With a single key there is
    // nothing to rotate to — a long bench just converts one stall into minutes of self-inflicted
    // "all keys cooling down" dead time (observed live). Cap the solo-pool bench at 3s.
    const benchSecs = this.keyStates.length === 1
      ? 3
      : Math.min(45 * Math.pow(2, s.hang_strikes - 1), 600);
    s.cooldown_until = Math.max(s.cooldown_until, now + benchSecs);
    if (this.keyStates.length > 1) this.shareCooldown(s, s.cooldown_until);
    // Poison the latency estimate too, so pass-1 stops preferring it even after the bench expires.
    s.ewma_first_ms = Math.max(s.ewma_first_ms, 60_000);
    Logger.warn(`[ApiKeyManager] KEY #${idx + 1} (${s.label || s.provider || '?'}) hung before first token — benched ${benchSecs.toFixed(0)}s (strike ${s.hang_strikes})`);
  }

  /** Pool size — lets the adapter pick a tighter first-token budget when rotation is possible. */
  public size(): number {
    return this.keyStates.length;
  }

  /**
   * True when EVERY key in the pool has most recently failed auth (401/403). Auth failures are
   * permanent for a given key string — sleeping through a cooldown and retrying the same key can
   * never succeed, it just adds dead seconds to every turn. Callers should fail fast with an
   * actionable "fix your key" error instead of waiting. A success resets the counters (see
   * reportKeyResult), so a key fixed mid-session recovers on its next use.
   */
  public allKeysAuthDead(): boolean {
    return this.keyStates.length > 0 &&
      this.keyStates.every(s => s.consecutive_401 > 0 || s.consecutive_403 > 1);
  }

  public getStates() {
    const now = this.clock() / 1000;
    return this.keyStates.map(s => ({
      label: s.label || s.provider || 'key',
      model: s.model || 'default',
      baseURL: s.baseURL || 'default',
      ok: s.total_ok,
      fail: s.total_fail,
      onCooldown: s.cooldown_until > now,
      cooldownSecs: Math.max(0, s.cooldown_until - now),
      firstTokenMs: s.ewma_first_ms,
      hangs: s.hang_strikes,
      rpm: s.rpm || 0,
      lastMinute: s.local_starts.filter(t => this.clock() - t < RPM_WINDOW_MS).length,
    }));
  }
}
