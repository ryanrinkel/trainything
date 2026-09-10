/**
 * Side-effect module: silences Node's `node:sqlite` ExperimentalWarning and
 * nothing else.
 *
 * Plan §3 accepts the ExperimentalWarning as the cost of dropping the
 * better-sqlite3 native dependency. A CLI that prints a stack trace on every
 * invocation is not shippable, so we drop that one warning and re-print the
 * rest exactly as Node would.
 *
 * MUST be the first import of any entry point that loads `node:sqlite`,
 * because Node emits the warning at module-load time.
 */
function isSqliteExperimentalWarning(warning: Error): boolean {
  return warning.name === 'ExperimentalWarning' && /sqlite/i.test(warning.message);
}

process.removeAllListeners('warning');
process.on('warning', (warning: Error) => {
  if (isSqliteExperimentalWarning(warning)) return;
  // Node's own default handler formats warnings this way.
  const name = warning.name || 'Warning';
  const detail = warning.stack ?? `${name}: ${warning.message}`;
  process.stderr.write(`${detail}\n`);
});
