// Host half. Deliberately ESM with a real `apply` export:
// a CommonJS `module.exports = { name }` (no apply) makes the row report
// `enabled: true` while `fiberPhase` stays null - the fiber never installs,
// client.js is never loaded, and nothing errors out (dsh-app-boot only
// reports a misleading "failed to import").
export function apply() {}
