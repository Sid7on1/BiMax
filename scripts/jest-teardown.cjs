// Never infer a deletion target from worker configuration or an environment variable.
module.exports = () => globalThis.cleanupBimaxTestRun?.();
