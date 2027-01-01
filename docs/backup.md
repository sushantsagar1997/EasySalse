# Backup and restore

The app backs up its database by itself while it runs. There is nothing to start and nobody has to stop billing.

| | |
| --- | --- |
| When | When the app starts, if the last backup is more than an hour old, and then every hour. Owners can also press **Back up now** on the **Backups** screen |
| Where | `cafe-pos-data-backups` in the Windows user folder, beside `cafe-pos-data` |
| Kept | The newest 24, and the last one of each business day for the newest 30 days with a backup. Older ones are deleted |
| Inside | Everything entered in the app: bills, menu, expenses, staff, salaries, ID numbers, logins, settings and history |
| Not inside | The Wi-Fi certificate. On a new computer the app makes a new one, and each device has to trust it once again |

File names show the time in India, such as `cafe-2027-01-31_21-30-05.db`. Do not rename the files, because the app finds them by name. To keep one forever, copy it somewhere else.

> **Backups are private.** They are not encrypted, and contain salaries, Aadhaar and PAN numbers. Keep a USB drive with backups locked away, or encrypt it with BitLocker To Go. Think carefully before choosing a folder that syncs to the internet.

## Add a second folder

The backups above are on the same computer, so they do not help if it is stolen or its disk breaks. Set a second folder, such as a USB drive, and every backup is copied there too:

1. Make the folder, for example `E:\CafeBackups`.
2. Open a command window and run `setx CAFE_BACKUP_COPY_DIR "E:\CafeBackups"`.
3. Close the cafe app's window and start it again. The **Backups** screen now shows the second folder.

If the drive is not plugged in, the Backups screen and the history log say so, and the backups on the computer continue.

## Restore a backup

**Everything entered after the backup was taken will be missing**, so choose the newest good one. New bills will use those missing bill numbers again, so keep the paper receipts from that time and enter those bills again.

1. Close the cafe app's black window.
2. Open a command window in the app's folder. In File Explorer, open the folder, click the address bar, type `cmd` and press Enter.
3. Run `npm run restore-backup` to see the list of backups.
4. Run it again with the one you want: `npm run restore-backup -- cafe-2027-01-31_21-30-05.db`. For a file on a USB drive, give its full path in quotes: `npm run restore-backup -- "E:\CafeBackups\cafe-2027-01-31_21-30-05.db"`.
5. Start the app. Everyone logs in again, with the passwords from the time of the backup.

The command checks the backup before it changes anything, and refuses to run while the app is open. The data from before the restore is kept in `cafe-pos-data` as `before-restore-<time>.db`. To undo a restore, restore that file by its full path. Delete it when you no longer need it.

**New computer:** install the app as in the README, but restore the backup before the first start. No setup code is needed.

Do not copy a backup over `cafe.db` by hand. SQLite may keep recent changes in a second file beside it, and mixing the two can damage the data.

## Practise it

Do this once before relying on it, and every few months: on another computer, install the app, restore a backup from the USB drive, log in and compare a day's total. Then delete the data from that computer.

## For developers

- `server/backup/service.js` takes backups, using SQLite's online backup on a separate read-only connection. The copy is from a single moment, and is checked and written to disk before it gets its final name.
- `server/backup/files.js` has the names and the rule for deleting old ones, and `server/backup/restore.js` the restore.
- The schedule starts in the `start()` function of `server/modules/backups.js`.
- `CAFE_DATA_DIR` moves the backups too: they are always in the data folder's name plus `-backups`. The demo has its own, and never uses the second folder.
