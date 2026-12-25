try { process.loadEnvFile('.env.local'); } catch { /* optional */ }
import { ownerUrl } from './migrate';
import { seedFixtures } from '../src/lib/fixtures';
const r = await seedFixtures(ownerUrl(), { force: false, phase3: 'full' });
console.log(r.skipped ? 'fixtures already present (run npm run db:reset first to rebuild)' : 'fixtures seeded');
