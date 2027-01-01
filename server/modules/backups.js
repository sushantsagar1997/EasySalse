import { createBackups } from '../backup/service.js';
import { createBusinessDay } from '../lib/business-day.js';
import { AppError } from '../lib/errors.js';

/** Backups of the whole database, so owners only. Restoring is done on the cafe computer: server/cli/restore-backup.js */
export default {
  name: 'backups',
  permissions: { 'backups.manage': ['owner'] },
  screens: [{ id: 'backups', title: 'Backups', permission: 'backups.manage', script: '/screens/backups.js', order: 830 }],

  setup(ctx) {
    const { config, history, now, settings } = ctx;
    if (!config.databaseFile) return; // tests with an in-memory database
    ctx.backups = createBackups({
      databaseFile: config.databaseFile, dir: config.backupDir, copyDir: config.backupCopyDir,
      history, now, dayOf: (time) => createBusinessDay(settings).day(time),
    });
  },

  start: ({ backups }) => backups?.start(),

  routes(api, { backups, history }) {
    const service = () => {
      if (!backups) throw new AppError(503, 'Backups are not set up.');
      return backups;
    };
    api.get('/', 'backups.manage', () => service().status());
    api.post('/', 'backups.manage', async (req) => {
      let name;
      try {
        name = await service().run();
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw new AppError(500, `The backup failed: ${error.message}`);
      }
      history.record({ user: req.user, action: 'backup.create', entityType: 'backup', entityId: name, summary: `Made the backup ${name}` });
      return service().status();
    });
  },
};
