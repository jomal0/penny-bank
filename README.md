# Penny Bank

## Put it online with GitHub Pages
1. Create a **public** repository named `penny-bank`.
2. Upload all the files in this folder and commit.
3. **Settings > Pages**: Source = *Deploy from a branch*, Branch = `main`, folder = `/ (root)`. Save.
4. After a few minutes open `https://YOURNAME.github.io/penny-bank/`.

## Code lock
The app can ask for a 4-8 number code (More > Code lock). It keeps out casual snooping; it does not encrypt your records.
You can also turn on Face ID or fingerprint unlock (More > Code lock). The phone does the scan; the app never sees your face or finger.
The code always works too. If your phone accepts its passcode in place of Face ID, anyone who knows that passcode can open the app.

When you create a code you are shown a recovery code once. It resets a forgotten code and keeps your records.
If you lose both, the only way back is to erase the app's data on that device and restore a backup.

## Where your records are
With `config.js` left blank, records stay on the device and browser you use. Save a backup regularly (More > Save a backup).
Clearing browser data or removing the app can delete them.

## Optional: database and sign-in (Supabase)
1. Create a project at supabase.com and run `schema.sql` in its SQL Editor.
2. Put the Project URL and **publishable** key in `config.js`. Never put a secret key or database password here.
3. In Supabase **Authentication > URL Configuration**, set Site URL and Redirect URLs to your app address.
4. Save a backup first, create your account, then restore the backup.
5. Turn off new sign-ups once your account exists, unless others should register.
