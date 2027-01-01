# EasySalse

Point of sale and cafe management for Cafe Vanabella. One computer in the cafe runs the app, and tablets, laptops and phones open it in a browser over the cafe Wi-Fi. It works without internet.

**Ready now:** daily expenses, the owner dashboard, logins for owner, manager and cashier, staff list, owner-only salary and ID documents, owner approvals, history log and settings, counter billing with the table map and menu, and automatic backup. **Not built here yet:** attendance, stock, festivals and chat helper.

> **This repository is public.** Never add real names, salaries, ID numbers, passwords or the data folder to it.

## Start it on the cafe computer

These steps assume a Windows laptop.

1. Install the **LTS** version of Node.js from [nodejs.org](https://nodejs.org) (22.16 or newer).
2. On GitHub choose **Code > Download ZIP**, and unzip it, for example to `C:\CafePOS`.
3. Double-click **`start-cafe.bat`**. The first start needs internet once. If Windows Firewall asks, allow **Private networks**.
4. Open `https://localhost:8443` on that computer. The browser warns that it does not know the certificate. Trust the certificate first, as described below, or choose Advanced and continue.
5. Type the **setup code** from the black window and create the first owner login. Add everyone else under **Logins**.

Keep the black window open. Closing it stops the app for everyone.

**Try it with made-up data first:** open a command window in the folder and run `start-cafe.bat --demo`. It uses a separate database and prints three demo logins. Stop the real app first, because only one can run at a time.

On Mac or Linux: `npm ci`, then `npm start` or `npm run demo`.

## Connect a tablet, phone or laptop

1. Join the cafe Wi-Fi and open the "first time on a new device" address from the black window, such as `http://192.168.1.10:8080`.
2. Download the cafe certificate and trust it, following the steps on that page. This is needed once per device. Check that its fingerprint matches the one in the black window.
3. Open the app and bookmark it.

## Set up billing

1. Log in as an owner and open **Menu and tables** to add your items, prices and tables.
2. Open **Settings** to choose the GST option and fill in the address, phone and paper width for the receipt. No GST is charged unless you change it.
3. Take a test bill and print it. In the print window, choose the receipt printer and its paper size, and turn off headers and footers.

[How billing works](docs/billing.md) explains the rules and the data.

## Before using it for real work

- **Keep the laptop awake:** in Windows power settings, set sleep to Never while plugged in, and closing the lid to Do nothing.
- **Keep its address the same:** reserve an IP address for the laptop in the Wi-Fi router, or bookmarks will stop working when it changes.
- **Use a private Wi-Fi:** customers should be on a separate guest network.
- **Protect the laptop:** use a Windows password and turn on BitLocker or device encryption. Salaries and ID numbers are not encrypted inside the database file, so anyone who can open the laptop's files can read them.
- **Start by itself (optional):** press Win+R, type `shell:startup`, and put a shortcut to `start-cafe.bat` there.
- **Back up to a second place:** the app backs itself up every hour, but onto the same laptop. [Add a USB drive](docs/backup.md#add-a-second-folder), and practise a restore once.

The data is in `cafe-pos-data` in your Windows user folder, not in the code folder, so you can replace the code to update the app.

**Something went wrong with the data?** Follow [Restore a backup](docs/backup.md#restore-a-backup).

**Owner locked out?** Another owner can reset the password under Logins. If there is no other owner, run `npm run reset-password -- username` on the cafe computer.

## Who can see what

| | Owner | Manager | Cashier |
| --- | --- | --- | --- |
| Billing, receipts and dues | Yes | Yes | Yes |
| Refunds, cancelled bills and discounts above the limit | Yes, with a reason | Needs an owner | Needs an owner |
| Menu and tables | Yes | View, and ask for a price change | No |
| Approvals | Decides all | Own requests | Own requests |
| Staff names, jobs and phone numbers | Yes, can edit | View only | No |
| Salary, Aadhaar and PAN | Yes | No | No |
| History, logins, backups and settings | Yes | No | No |

## Guesses to confirm

| Guess | Where to change it |
| --- | --- |
| A Windows laptop stays on in the cafe as the server | This page |
| Totals are rounded to the nearest rupee | `server/billing/calc.js` |
| Leaving an amount due needs the customer's name and phone number | `server/billing/service.js` |
| One 58 mm thermal printer prints both receipts and kitchen tickets. It has not been tested yet | Settings screen for the paper width |
| "Up to 3 owners" means at most three active owner logins, each on any number of devices | `server/modules/users.js` |
| Managers see staff phone numbers but cannot edit staff | `server/modules/staff.js` |
| An owner's own action needs a reason but no second owner | `server/approvals.js` |
| Logins end after 12 hours, and after 2 idle hours for owners and managers | `server/auth.js` |
| Passwords need 10 characters for owners and managers, 6 for cashiers | `server/passwords.js` |
| A backup every hour, keeping the newest 24 and one a day for 30 days | `server/backup/service.js` |
| Backups are beside the data folder, with an optional second folder such as a USB drive | `server/config.js` |
| Backups are not encrypted, like the database itself | `server/backup/service.js` |
| Documents are stored as numbers only, without photos or scans | `server/modules/staff.js` |

## For developers

`npm test` runs the tests. [Adding a feature](docs/adding-a-feature.md) explains how billing and other parts plug in. `CAFE_DATA_DIR`, `CAFE_BACKUP_COPY_DIR`, `CAFE_HTTPS_PORT` and `CAFE_HTTP_PORT` change the defaults.
