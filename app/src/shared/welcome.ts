export const SAMPLE_CHECK = '/bin/sh ./verify.sh';

export interface WelcomeSample {
  root: string;
  passedAt: number;
  checks: number;
}

export interface WelcomeEvidence {
  sample: WelcomeSample | null;
  verified: number;
  indexed: number;
  facts: number;
}

export interface WelcomeProject { id: string; root: string }

export const PROJECT_FINISH_ALERT = {
  passed: 'Verification passed',
  completed: 'Run finished. Open Bimax to review the result.',
  incomplete: 'Run needs your review',
} as const;
