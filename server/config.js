import os from 'node:os';
import path from 'node:path';

function port(name, fallback) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error(`${name} must be a port number`);
  return value;
}

export function readConfig({ demo = false } = {}) {
  // Kept outside the code folder, so replacing the code with a newer copy never touches the cafe's data.
  const live = path.resolve(process.env.CAFE_DATA_DIR ?? path.join(os.homedir(), 'cafe-pos-data'));
  const dataDir = demo ? `${live}-demo` : live;
  return {
    demo,
    dataDir,
    databaseFile: path.join(dataDir, 'cafe.db'),
    // Beside the data folder, not in it, so deleting or replacing one leaves the other.
    backupDir: `${dataDir}-backups`,
    // Optional second folder, such as a USB drive. Demo data never goes there.
    backupCopyDir: !demo && process.env.CAFE_BACKUP_COPY_DIR ? path.resolve(process.env.CAFE_BACKUP_COPY_DIR) : null,
    certificateDir: path.join(dataDir, 'certificates'),
    httpsPort: port('CAFE_HTTPS_PORT', 8443),
    httpPort: port('CAFE_HTTP_PORT', 8080),
  };
}
