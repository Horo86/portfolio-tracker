# Changelog

What changed in each version of Portfolio Tracker, newest first. "Unreleased" collects what pull requests merged since the last version; the version bump moves it under the new version's number. The app shows these notes on its About page, and each GitHub release uses its version's section.

## Unreleased

## 1.2.0

### Added
- The dashboard shows how the value of your securities and your invested capital changed over time, from one month to the whole history; its table of the chart scrolls in a box of its own height.
- A security's page shows its price over time with your average cost, your purchases, sales and dividends, and what your position was worth, on its own scale on the right, in the currency of the view; manual or out-of-date prices are dashed.
- The price chart offers the same periods as the dashboard: 1 month, 6 months, 1, 3 and 5 years, and all.
- Under the price chart, "Show the trades" lists your purchases, sales, dividends and splits in a box that scrolls.

### Changed
- After this update the app downloads the price history of every security again, once, in the background, so that prices before a stock split are on today's scale; with many securities this takes a few minutes, and meanwhile the charts say that the price history is being updated. From then on it does so by itself whenever the price source rescales a series.

### Fixed
- After a split, a manual price entered before it is converted to the new number of shares until you enter a new one.
- Italian dates after a preposition now read correctly when the day is 8 or 11 ("dall'8 novembre", "l'11 novembre").

## 1.2.0-rc.2

### Added
- The price chart on a security's page also shows what your position was worth over time, on its own scale on the right, in the currency of the view.

### Changed
- The price chart offers the same periods as the dashboard: 1 month, 6 months, 1, 3 and 5 years, and all.
- Under the price chart, "Show the trades" now lists only your purchases, sales, dividends and splits, in a box that scrolls; the long day-by-day table is gone. The dashboard's table of the chart also scrolls in a box of its own height.

## 1.2.0-rc.1

### Added
- The dashboard shows how the value of your securities and your invested capital changed over time, from one month to the whole history.
- A security's page shows its price over time with your average cost and your purchases, sales and dividends; manual or out-of-date prices are dashed.

### Changed
- After this update the app downloads the price history of every security again, once, in the background, so that prices before a stock split are on today's scale; from then on it does so by itself whenever the price source rescales a series.

### Fixed
- After a split, a manual price entered before it is converted to the new number of shares until you enter a new one.
- Italian dates after a preposition now read correctly when the day is 8 or 11 ("dall'8 novembre", "l'11 novembre").

## 1.1.0

### Added
- A dark theme. The app follows your device's light or dark setting; you can fix it to light or dark in Settings, for each browser.
- A page to update, in one go, the prices of all securities whose prices you enter by hand, from the holdings list.
- Before saving a security you can check which source, exchange and latest price it would get.
- Administrators can turn price sources on and off, order them, set preferred exchanges and start an update from the Administration page.
- Administration has a Security card: how long sessions last and the limits on failed logins, changed after confirming your password (and your code, with two-factor sign-in). A shorter session length also applies to sessions already open. The same settings are available to administrators through the API.
- Administrators can require two-factor sign-in for every user; anyone without it is asked to set it up at their next visit.

### Changed
- Every page now fits phones and tablets.
- `PT_SESSION_IDLE_DAYS` above 30 and `PT_SESSION_ABSOLUTE_DAYS` above 90 are now read as 30 and 90; the start log says so.

### Fixed
- The colour choices in Settings are drawn at their intended size again.

### Security
- The image is built on Python 3.12.16 and its web build on Node 24.22.3, the latest security releases, and the server and web libraries (FastAPI, SQLAlchemy, Pydantic, React, React Router, Vite and others) were updated to their latest patch or minor releases.

## 1.1.0-rc.2

### Fixed
- One user can no longer use up all the price checks the instance allows at the same time.

### Security
- The image is built on Python 3.12.16 and its web build on Node 24.22.3, the latest security releases, and the server and web libraries (FastAPI, SQLAlchemy, Pydantic, React, React Router, Vite and others) were updated to their latest patch or minor releases.

## 1.1.0-rc.1

### Added
- A dark theme. The app follows your device's light or dark setting; you can fix it to light or dark in Settings, for each browser.
- A page to update, in one go, the prices of all securities whose prices you enter by hand, from the holdings list.
- Before saving a security you can check which source, exchange and latest price it would get.
- Administrators can change, through the API, how long sessions last and how many failed logins lead to a block; a shorter session length also applies to sessions already open.
- Administration has a Security card: session length and the limits on failed logins, changed after confirming your password (and your code, with two-factor sign-in).
- Administrators can require two-factor sign-in for every user; anyone without it is asked to set it up at their next visit.
- Administrators can turn price sources on and off, order them, set preferred exchanges and start an update from the Administration page.

### Changed
- Every page now fits phones and tablets.
- `PT_SESSION_IDLE_DAYS` above 30 and `PT_SESSION_ABSOLUTE_DAYS` above 90 are now read as 30 and 90; the start log says so.

### Fixed
- The colour choices in Settings are drawn at their intended size again.
- The price sources are called by the same name everywhere (Yahoo Finance, OpenFIGI, Frankfurter).
- "Check the price source" can no longer be pressed before the currency and the unit are set.

## 1.0.2

### Changed
- The hint of the About row in Settings now also names the third-party licences, which the About page shows.

### Fixed
- The limit on failed logins no longer stops working for a username after many hours of failed attempts in a row.

## 1.0.1

### Changed
- The database, its folder and the copies made before an upgrade are now readable only by the app's user (files `0600`, folders `0700`); an existing installation is tightened at the next start. Other users of the host can no longer read them (`docs/backup-format.md`).
### Fixed
- The limits on failed logins keep their counts under a flood of attempts on other usernames: an attacker who filled the limiter's memory with blocked usernames of their own could make it forget a user's failed attempts after a few requests.
- An administrator can no longer reset their own password from the Users list through the API (the screen never offered it): the server refuses it. Your own password is changed in Settings.
- The limit on failed logins per address counts an IPv6 visitor by its /64 network: changing address inside one's own network no longer avoids the block. IPv4 visitors are counted per address, as before.

## 1.0.0

### Added
- The first stable release. It contains everything of the release candidates: first name, last name and e-mail at registration, the release notes in the app, two-factor sign-in, the reverse proxy section of the README and small improvements (see the sections below).

### Changed
- The import preview shows the account of each line when the file has several accounts.

## 1.0.0-rc.3

### Added
- Two-factor sign-in on the server: a code from an authenticator app after the password, ten single-use recovery codes, and a limit on wrong codes.
- The login asks for the code of the authenticator app (or a recovery code) after the password, says how many attempts are left, and goes back to the password when the time for the code runs out.
- An administrator is taken to set up two-factor sign-in before anything else: scan the QR code (or type the key), confirm a code, then save the ten recovery codes, shown once.
- Settings has a row for two-factor sign-in: turn it on, turn it off, or make new recovery codes (each asks for the password and a code), with the number of recovery codes left.
- The Users screen shows who has two-factor sign-in and lets an administrator turn it off for another user; that user then sees a notice with the date until they dismiss it.
- An administrator can turn off another user's two-factor sign-in (for a lost phone); the user is told at the next login. Resetting a user's password does not turn it off.
- `reset-password <username> --disable-2fa` in the container also removes that user's two-factor sign-in: the way back in for an administrator who lost the phone and the recovery codes.
- `PT_REQUIRE_2FA`: `admins` (the default) obliges every administrator to set up two-factor sign-in before anything else; `off` obliges nobody.
- Resetting a user's password, and turning off a user's two-factor sign-in, ask the administrator's own password again (and a code, when the administrator has two-factor sign-in).
- The app's answers are never kept by a browser or proxy cache (`Cache-Control: no-store` on the API).
- The Holdings list has a filter "Only without a price source".
- The Administration page shows the price sources in use, read only: for ETFs and stocks, bonds, exchange rates and the security type, the sources switched on, in order, with how many securities each found.
- The log warns once per start when a reverse proxy's forwarded headers come from an address not in `PT_TRUSTED_PROXIES`; the README explains why the variable is needed behind a proxy.

### Changed
- The dashboard says the securities with no price source in one line, "No price source for N securities", which opens the Holdings list with only those.
- The About page's cards are spaced like those of the other pages.
- "Add" in the security search also fills in the symbol as the ticker for a result with an ISIN, so a CSV row without ISIN finds that security by its ticker; "Create in <currency>" still fills in only the ISIN.
- Backups now hold each user's two-factor secret, so two-factor sign-in keeps working after a restore. The archive is not encrypted: whoever has it can produce the sign-in codes. Encrypt it and keep it away from the server (`docs/backup-format.md`).
- The README's Security section tells what to do before the app is reachable from the Internet: set up two-factor sign-in for every administrator, save the recovery codes, use HTTPS only, and how a locked-out administrator gets back in.
- The database is upgraded at the first start of this version (two new tables for two-factor sign-in), after the usual copy in `backups/pre-migration/`.

### Fixed
- Creating a user with the Administrator role asks the administrator's own password again (and a code, when the administrator has two-factor sign-in), like resetting a password.
- The recovery codes shown when an administrator sets up two-factor sign-in stay on the page until "I saved the codes", also after switching to another tab or app and back.

## 1.0.0-rc.2

### Changed
- Data folders of the previews 0.9.0 and 1.0.0-rc.1 are not upgraded: the app stops with "this data folder comes from a preview version; start from an empty folder" and changes nothing in them. Export your transactions as CSV in the preview and import them into a new installation.
- You still sign in with your username.
- Usernames may use letters of any alphabet, digits and `. _ - @ +` (3 to 64 characters), so an e-mail address can be a username; `Àlex` and `àlex` are the same user.
- A failed login records only the username of an existing user, never the text typed for an unknown one.
- The database schema starts again from one baseline revision, which future versions upgrade.

### Added
- First name, last name and e-mail address for every user, asked when the administrator and each new user are created. The e-mail is kept for later: nothing is sent to it.
- The dashboard greets you by name, and the Users screen shows each user's name and e-mail.
- The release notes, on the About page: select the version.

### Fixed
- Long names and e-mail addresses wrap instead of overflowing the page.

## 1.0.0-rc.1

### Added
- Backup by command (`python -m portfolio_tracker backup`): one checked ZIP file with the whole database, without the price-source credentials and the sessions.
- Restore by command into a new, empty installation, checked before anything is written.
- A System section on About for administrators: the database schema, the last upgrade, the copies taken before upgrades and the latest backup.
- The licences of the third-party software, on About.
- A security without an ISIN can get one later, also while transactions use it: it then gets automatic prices.

### Changed
- Upgrades are safer: free space is checked first, a verified copy of the database is kept before any change, a failed upgrade is not retried in a loop, and the three newest copies are kept.
- A holding's price status names the exchange, the symbol and the date of the latest close.
- Security search lists each result with its symbol and exchange, warns when the source did not confirm the ISIN, and says when a result has no ISIN.
- The README explains installing and using the app step by step.

### Fixed
- A listing found by ISIN on an exchange must match the ticker confirmed for that exchange, so a holding is never priced from another security.
- Long security names wrap on the dashboard, the holdings list and the holding's page.

## 0.9.0

### Added
- First preview: accounts in their currency; purchases, sales, dividends, coupons, deposits, withdrawals and splits, with average cost and gains gross and net of taxes; bonds by nominal.
- Import of Directa Excel exports and of the app's own CSV, always with a preview to check before anything is saved; export of all transactions as CSV.
- Automatic daily closing prices for ETFs and stocks found by ISIN, and ECB exchange rates; prices entered by hand for anything else.
- Dashboard with allocation, income and best and worst securities; holdings list and holding pages.
- Italian and English, four colour themes, and several users, each seeing only their own portfolio.
- One container image with its health check, a database copy before each upgrade, and a security baseline: Argon2id passwords, revocable sessions, login limits and a strict content security policy.
