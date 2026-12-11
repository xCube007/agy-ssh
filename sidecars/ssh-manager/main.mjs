import { startSidecarMain } from '../../dist/sidecar/index.js';

startSidecarMain().catch((err) => {
  console.error('[agy-ssh-sidecar] Fatal error:', err);
  process.exit(1);
});
