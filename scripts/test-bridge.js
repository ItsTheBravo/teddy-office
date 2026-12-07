// Runs the bridge's Python tests (bridge/test_*.py) with the same Python the extension uses by default.
// Run with: npm run test:bridge. Needs Python 3 with pywin32, python-docx, openpyxl and pymupdf.
const { spawnSync } = require('child_process');
const path = require('path');

const root = path.resolve(__dirname, '..');
const [exe, ...args] = process.platform === 'win32' ? ['py', '-3'] : ['python3'];
const run = spawnSync(exe, [...args, '-m', 'unittest', 'discover', '-s', 'bridge', '-p', 'test_*.py'], {
  cwd: root,
  stdio: 'inherit',
  windowsHide: true,
});
if (run.error) {
  console.error(`Couldn't run Python (${exe}): ${run.error.message}`);
  process.exit(1);
}
process.exit(run.status ?? 1);
