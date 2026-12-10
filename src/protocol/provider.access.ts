export type ProviderAccessStatus = 401 | 403;

export function providerAccessMessage(status: ProviderAccessStatus): string {
  return status === 401
    ? 'Provider sign-in failed (401). Check the credentials for the selected provider.'
    : 'Provider access denied (403). Check that your provider account has access to the selected model.';
}
