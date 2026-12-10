export type AccountProvider = 'google' | 'github';
export interface AccountUser { id: string; email: string | null; displayName?: string; avatarUrl?: string }

export const ACCOUNT_AVATAR_ORIGINS = [
  'https://lh3.googleusercontent.com', 'https://lh4.googleusercontent.com',
  'https://lh5.googleusercontent.com', 'https://lh6.googleusercontent.com', 'https://avatars.githubusercontent.com',
] as const;
export interface AccountState { user: AccountUser | null; error?: string }
export interface AccountUsage { tokensUsed: number; tokenBudget: number; resetAt: string }
export type AccountResult = { ok: true } | { ok: false; error: string; cancelled?: true };

export interface AccountApi {
  state(): Promise<AccountState>;
  onState(callback: (state: AccountState) => void): () => void;
  providers(): Promise<Record<AccountProvider, boolean> | null>;
  sendCode(email: string): Promise<AccountResult>;
  verifyCode(email: string, code: string): Promise<AccountResult>;
  signIn(provider: AccountProvider): Promise<AccountResult>;
  cancelSignIn(): Promise<void>;
  signOut(): Promise<AccountResult>;
  usage(): Promise<AccountUsage | null>;
}
