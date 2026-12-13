// Runs the Electron e2e; on headless Linux wraps it in xvfb-run.
import { spawnSync } from 'node:child_process';

const headlessLinux = process.platform === 'linux' && !process.env.DISPLAY;
const cmd = headlessLinux ? 'xvfb-run' : 'tsx';
const args = headlessLinux ? ['-a', '--server-args=-screen 0 1600x1000x24', 'tsx', 'e2e/app.e2e.ts'] : ['e2e/app.e2e.ts'];
const res = spawnSync(cmd, args, { stdio: 'inherit', env: process.env });
process.exit(res.status ?? 1);
