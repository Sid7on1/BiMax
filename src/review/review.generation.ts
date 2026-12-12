let generation = 0;

export const reviewGeneration = (): number => generation;

export function advanceReviewGeneration(): number {
  return ++generation;
}

export function restoreReviewGeneration(recorded: number): void {
  if (Number.isSafeInteger(recorded) && recorded > generation) generation = recorded;
}
