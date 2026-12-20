PERFECT CLEAN - NETLIFY VERSION
==============================

This is the complete Netlify version of the Perfect Clean team clocking system.

WHAT IS INCLUDED
----------------
public/index.html                  Main links page
public/master.html                 Master dashboard
public/all-teams.html              All teams page
public/team-1.html                 Team 1 - Nicu, Mirabella
public/team-2.html                 Team 2 - Mihaela, Nicolae
public/team-3.html                 Team 3 - John, Biblica
public/team-4.html                 Team 4 - Mihaita, Somna
public/team-5.html                 Team 5 - Tiberiu, Constansa
public/team-6.html                 Test Crew - Tester 1, Tester 2 (field testing)
public/perfect-clean-logo.png      Perfect Clean UK logo
netlify/functions/api.mjs          Server-side API
netlify/database/migrations/       Netlify Database tables
netlify.toml                       Netlify publish/functions settings
package.json                       Includes @netlify/database

PERMANENT CENTRAL STORAGE
-------------------------
Records are saved server-side in Netlify Database (Postgres), not only on the
phone/browser. This includes:

- Original Clock In / Clock Out submissions
- Submission history
- Manager amendments, kept separate from originals
- Audit history
- Pay-cycle and invoice-rate settings
- App records/history
- End-of-month invoices

Browser storage is only an offline queue/cache. The pages autosave and retry
queued records when connection returns. Duplicate submissions are blocked with
idempotency keys.

IMPORTANT: DO NOT USE NETLIFY DROP FOR THIS VERSION
---------------------------------------------------
Netlify Drop/manual drag-and-drop is for static files and will not correctly
deploy the Function + Database part. Deploy from GitHub or Netlify CLI.

EASIEST DEPLOY: GITHUB TO NETLIFY
---------------------------------
1. Unzip Perfect-Clean-Netlify.zip.
2. Put the CONTENTS into a GitHub repository root. The root must contain:
   netlify.toml
   package.json
   public/
   netlify/

   Do not put everything inside another folder.
   Do not upload the ZIP itself into the repository.

3. In Netlify, choose Add new project > Import an existing project.
4. Choose GitHub and select the repository.
5. Build settings should be read from netlify.toml:
   Publish directory: public
   Build command: echo Perfect Clean Netlify build
   Functions directory: netlify/functions

6. Before or immediately after first deploy, add environment variable:
   MANAGER_PIN = your manager PIN

   Netlify location:
   Project configuration > Environment variables > Add a variable

   Make sure the variable is available to Functions. Use the same PIN that
   management enters on master.html.

7. Deploy the production branch/main branch.
8. Netlify automatically provisions Netlify Database because package.json
   includes @netlify/database, and applies the migration in
   netlify/database/migrations/0001_perfect-clean/migration.sql.

LIVE LINKS AFTER DEPLOY
-----------------------
Replace YOUR-SITE with your Netlify site name:

https://YOUR-SITE.netlify.app/
https://YOUR-SITE.netlify.app/master.html
https://YOUR-SITE.netlify.app/all-teams.html
https://YOUR-SITE.netlify.app/team-1.html
https://YOUR-SITE.netlify.app/team-2.html
https://YOUR-SITE.netlify.app/team-3.html
https://YOUR-SITE.netlify.app/team-4.html
https://YOUR-SITE.netlify.app/team-5.html

Pretty links also work:
https://YOUR-SITE.netlify.app/master
https://YOUR-SITE.netlify.app/team-1
https://YOUR-SITE.netlify.app/team-2
https://YOUR-SITE.netlify.app/team-3
https://YOUR-SITE.netlify.app/team-4
https://YOUR-SITE.netlify.app/team-5

TEST AFTER DEPLOY
-----------------
1. Open /api/health
   It should show ok:true, database:"Netlify Database",
   managerConfigured:true and record counts.

2. Open one team page on a phone.
3. Clock in/out and check it says saved to central database.
4. Open Master on another device/browser.
5. Unlock with manager name + MANAGER_PIN.
6. Check Database shows Netlify Database connected.
7. Make a manager amendment and confirm original + corrected hours both show.
8. Submit/check an end-of-month invoice from a team page and Master.

NETLIFY CLI ALTERNATIVE
-----------------------
From inside the unzipped folder:

npm install
npx netlify login
npx netlify init
npx netlify env:set MANAGER_PIN "your-manager-pin"
npx netlify deploy --prod

Do not delete the Netlify Database. Redeploying code does not delete saved
hours. Use Master backup/restore for an extra backup copy.
