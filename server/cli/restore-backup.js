// Run on the cafe computer, with the app stopped: npm run restore-backup -- <backup file>
// Without a file it lists the backups.
import fs from 'node:fs';
import path from 'node:path';
import { backupTime, listBackups } from '../backup/files.js';
import { restoreBackup } from '../backup/restore.js';
import { readConfig } from '../config.js';

const { databaseFile, backupDir, backupCopyDir } = readConfig();
const wanted = process.argv[2];

if (!wanted) {
  for (const dir of [backupDir, backupCopyDir].filter(Boolean)) {
    console.log(`\nBackups in ${dir}, newest first:`);
    const files = listBackups(dir);
    for (const { name } of files) console.log(`  ${name}`);
    if (!files.length) console.log('  none');
  }
  console.log('\nTo restore one, stop the app and run: npm run restore-backup -- <file name or full path>\n');
  process.exit();
}

const backupFile = [path.resolve(wanted), path.join(backupDir, wanted)].find((file) => fs.existsSync(file));
if (!backupFile) {
  console.error(`No backup found at ${wanted}. Run "npm run restore-backup" to see the list.`);
  process.exit(1);
}
try {
  const kept = restoreBackup({ backupFile, databaseFile });
  const time = backupTime(path.basename(backupFile));
  const when = time === null ? 'the backup was taken' : new Date(time).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  console.log(`\nRestored ${path.basename(backupFile)}. Anything entered after ${when} is not in it.`);
  if (kept) console.log(`The data from before the restore is kept in ${kept}`);
  console.log('Start the app again. Everyone needs to log in again.\n');
} catch (error) {
  console.error(`\nNothing was changed. ${error.message}\n`);
  process.exit(1);
}
