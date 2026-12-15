# eMCR release notes

## 1.1.8

Fixes from the December 2026 audit: the app no longer hangs on a weak signal, notifications open the
right person's records, signing out stops push alerts on the phone, App Lock covers everything, and
medicine reminders end by themselves.

**Needs a new store build:** Expo and React Native were updated (Expo 58.1, React Native 0.88.2), so
this cannot ship over the air. No new native modules and no new permissions; Android's "display over
other apps" permission (`SYSTEM_ALERT_WINDOW`, unused) is now blocked.

**Backend:** nothing has to be deployed first. Two optional server additions make notifications about
a patient with records in several clinics exact: `data.profileId` on the patient's own pushes, and
`recordIds` on each person in `GET /api/patients/me/family`. Without `recordIds`, a push about another
record of the same person says the person isn't in the family list instead of opening.

### Google Play "What's new" (under 500 characters)

```
• Opens faster on a weak signal, and says when you're seeing saved records
• Notifications open the right family member's records
• Signing out stops alerts on that phone, even when you're offline
• App Lock now covers every screen and pop-up
• Medicine reminders follow your time zone. Open the app now and then to keep them coming
• Bug fixes and improvements
```

### Full notes

- **Weak signal:** a reply that stalls halfway now times out instead of loading for ever; downloads
  stop only after 45 seconds without progress; an unreadable reply counts as a network error and is
  never saved as the record. The app opens at once from the stored sign-in and checks the account
  behind it.
- **Saved copies:** when the server is down (502, 503, 504) saved records stay on screen under a
  "can't update right now" banner; detail screens say so when a refresh failed.
- **Family:** a notification or reminder about someone else opens only once the app has switched to
  them; otherwise a message offers to try again. The family list is kept (encrypted) for offline use.
- **Sign-out:** the phone is taken off push, and a sign-out the server couldn't be told about is sent
  again later (the refresh token is kept apart for that, for at most 24 hours).
- **Reinstall (iPhone):** a sign-in left in the keychain by a deleted app is cleared on first launch.
  Updating from 1.1.7 keeps patients signed in.
- **App Lock:** the lock covers open sheets, the QR scanner and pop-ups, and hides the records from
  screen readers.
- **Medicine reminders:** scheduled up to 30 days ahead (fewer with many reminder times) and topped up
  whenever the app is opened; the last one asks to open the app. They follow the phone's time zone.
- **Booking:** the clinic can still be changed when its doctors couldn't load or it has none, and
  switching clinic never shows the previous clinic's data.
- **Share link:** a double tap can't create two links; when the reply is lost, the app says a link may
  exist and reloads the list so it can be revoked.
- **Other:** downloaded documents are cleared at launch; the server's maintenance message is shown in
  the app's language.

## 1.1.7

A rebuild of 1.1.6 under a new version number: **no app changes since 1.1.6**. Use it when 1.1.6
is already taken in a store (submitted or released), so a new build can go up.

What this build includes (from 1.1.5 and 1.1.6):

- Profile picture for you and your family members: take a photo or choose one from your photos
- Account deletion inside the app
- Contact support inside the app
- A crash screen
- A not-found screen
- An update check
- Android push notifications setup
- Consent at sign-up
- Clearer "record not available" and offline states
- Accessibility fixes

**Deploy steps:** the same as 1.1.6. If they were done for 1.1.6, there is nothing new to deploy.
Otherwise, deploy the backend (clinic-management `main`), run `pnpm prod db:indexes --apply`, and
set up the `GOOGLE_SERVICES_JSON` EAS file variable and FCM V1 credentials for Android push.

### Google Play "What's new" (under 500 characters)

If 1.1.6 never reached patients (for example, it was still in review), use the 1.1.6 text below,
since this is the first release with those changes. If 1.1.6 is already live:

```
• Maintenance update
```

## 1.1.6

Store-readiness fixes from the second 2026-11-15 audit: account deletion and contact support inside
the app, a crash screen, a not-found screen, an update check, Android push setup, consent at sign-up,
clearer "record not available" and offline states, and accessibility fixes.

**Deploy the backend first** (clinic-management `feat/patient-store-readiness`), then run
`pnpm prod db:indexes --apply`. New routes: `GET /api/patients/app-config` (public),
`GET`/`POST /api/patients/me/deletion-request`, `POST /api/patients/me/support`. The sign-up calls
now send `termsAccepted: true`; `POST /api/emcr/access-requests` rejects unknown fields, so **an
older backend refuses access requests from this app**. On an older backend the other new screens
show their error state and the update check does nothing.

**New direct dependency:** `expo-application` (it was already in the build as a dependency of
another package). **iPad is now off** (`supportsTablet: false`): if an iPad build was ever
published, put it back instead. **Android push** needs the `GOOGLE_SERVICES_JSON` EAS file
variable and FCM V1 credentials: see clinic-management `docs/EMCR_STORE_READINESS.md`, which also
lists the store, privacy-form and voucher decisions still open.

### Google Play "What's new" (under 500 characters)

```
• Ask for account deletion and contact support right in the app
• Clearer messages when a record is no longer available or you're offline
• Home works offline and shows when a section couldn't load
• Sign-in fields keep their labels while you type
• Respects your Reduce Motion setting
• Bug fixes and improvements
```

### Full notes

- **Account:** More → Delete account files a deletion request (reviewed by a person, finished within
  30 days) and shows its status; More → Contact support sends a message with the app version and
  device attached; new About screen with version and build.
- **Reliability:** crash screen instead of a closed app; branded not-found screen for bad links;
  required/optional update check (`EMCR_MIN_VERSION`, `EMCR_LATEST_VERSION` on the server); the splash
  stays up until the first screen is ready; a notification tapped while signed out opens after sign-in;
  after a session expires, sign-in returns you to the screen you were on.
- **States:** Home keeps an offline copy and shows section errors with retry; detail screens show
  "This record isn't available" for deleted or inaccessible records instead of a retry that can't work;
  reschedule explains why an appointment can't be moved; one shared error and skeleton style across lists;
  plain messages instead of "Request failed (500)".
- **Sign-up:** visible field labels; Terms and Privacy consent line on the sign-in code, invite and
  access-request steps; pasting a code from an SMS works.
- **Accessibility:** tab labels scale with text size (capped); Reduce Motion respected on the welcome
  carousel and the Quick Tour; App Lock is announced as a switch; status bar icons stay dark.
- **Design:** remaining raw colors moved to theme tokens; a typography scale added to the theme.

## 1.1.5

1.1.4 with a new look across the app, a profile picture for you and your family members, more
reliable medicine reminders, and the fixes from the 2026-11-15 audit.

**New native modules:** `expo-image-picker` and `expo-image-manipulator` (choose or take a profile
picture, then shrink it before upload). This cannot ship over the air: it reaches devices only
through a new store build. The photo library is opened through the system picker, and the camera
permission the app already had for QR sign-in now also covers taking a picture. After
`expo prebuild`, check the merged Android manifest for any storage/media permission the picker adds
(1.1.1 removed the unused ones), and remove it if the system photo picker covers it.

Deploy the backend first (clinic-management `feat/patient-photo`, plus the audit fixes). It adds the
`/api/patients/me/photo` route and returns the picture from `GET /api/patients/me` only when asked
(`?include=photo`). On an older server the app still works: the camera button is hidden and
everyone shows their initials.

### Store privacy declarations (update before submitting)

- **Google Play, Data safety:** declare **Photos and videos > Photos** as collected. Purpose: App
  functionality. Not shared with third parties. Optional (the patient chooses to add one). Encrypted
  in transit. Users can delete it (Remove picture in the app, or an account deletion request).
- **Apple, App Privacy:** add **Photos or Videos** under data linked to the user, used for App
  Functionality, not used for tracking.

### Google Play "What's new" (under 500 characters)

```
• A fresh new look across the app
• Add a profile picture for you and your family members
• Medicine reminders are more reliable for long courses and many prescriptions
• Clearer calendar: days you can't book are easy to tell apart
• Works better with large text and screen readers
• Bug fixes and improvements
```

### Full notes

**New look**
- Every screen is redesigned: clinic photos on sign-in and empty screens, a clearer home screen, and
  appointments grouped by month in your history.

**Profile picture**
- Take a photo or choose one from your photos for your profile and your family members' profiles.
  It shows in the header, on More and on Family.
- Removing a picture now asks you to confirm first.

**Medicine reminders**
- Tapping a reminder opens the right medicine on every day of the course, not only the first.
- Reminders keep working for patients with more than 50 prescriptions.
- A course ends at the end of its last day in clinic (Manila) time, wherever the phone is set.

**Privacy and security**
- When the clinic or the patient changes the password, the app asks you to sign in with the new one
  where it is required.

**Also**
- Titles on photo banners and the welcome slides no longer get cut off with large text or on short
  phones.
- Long medicine names on the home screen wrap to two lines.
- Days you can't book on the calendar are faded and struck through.
- Screen readers announce when appointments are loading.
- Moving an appointment no longer loads your clinic list.

## 1.1.4

1.1.3 plus the fixes from the 2026-11-08 audit. Medicine reminders are more reliable. Password
changes now also sign out other devices for accounts that manage a family member's record. App Lock
and screens across the app are tightened up.

There are no new native modules. **New permission:** `SCHEDULE_EXACT_ALARM`, so medicine reminders
arrive on time. It needs no Play declaration (`USE_EXACT_ALARM` would). On Android 14+ the patient
grants it from a hint on the Medicines screen. There is no over-the-air update, so this reaches
devices only through a new store build.

Deploy the backend first (clinic-management `fix/patient-api-audit`). On an older server the app
still works, but the family-manager sign-out doesn't happen, and the code step falls back to the
sign-in code with a notice.

### Google Play "What's new" (under 500 characters)

```
• Medicine reminders arrive on time and keep going for long-term medicines
• Reminders come back when you sign in again after your session ends
• Changing your password now also signs out other devices for family accounts
• The keyboard no longer covers fields on Android
• Bug fixes and improvements
```

### Full notes

**Medicine reminders**
- Medicines with no set duration keep their reminders until the clinic ends the prescription
  (before, they stopped after 30 days).
- If your session ends, reminders pause. They come back when you sign in again, and are removed if
  someone else signs in.
- Every family member's reminders stay in step with their prescriptions, not only the profile on
  screen.
- On Android, reminders can use exact alarms, so they aren't delayed by battery saving. A hint on
  the Medicines screen shows you where to allow this.

**Privacy and security**
- When you change or reset your password, other devices are signed out. This now also covers
  accounts that only manage a family member's record. Creating a first password doesn't sign
  anyone out.
- App Lock now also covers screens opened from links, and it is in place from the first frame when
  the app opens. After paying online, the lock comes back sooner.
- Sign-in tokens on iPhone stay on this device and are not included in backups.
- Clinic results that are still waiting for the doctor's review, and visit notes that aren't
  finished yet, no longer show in the app. This is a server change, so it applies to every version
  of the app.

**Also**
- Opening the app offline and then reconnecting now loads your profile.
- On Android, the keyboard no longer covers fields when booking, signing in, giving feedback or
  sharing.
- The visit feedback card no longer comes back after you send it.
- Notification times and "Today/Yesterday" use clinic time.
- Hardware Back on the booking form goes back to your appointments and asks before discarding.
- The Join button for video consults disappears when the call window closes.
- When a refresh fails, the screen shows a message instead of nothing.
- Searches on results and documents say when older items haven't been loaded yet.
- If a document can't be fetched from storage, the app asks you to try again instead of saying it's
  gone.
- Accessibility labels and larger touch targets throughout.

## 1.1.3

1.1.2 plus two account security changes. Creating or resetting a password now signs you out on your
other devices, and the app only offers a confirmation code to the record's own mobile number.

No new native modules or permissions. There is no over-the-air update, so this reaches devices only
through a new store build. Deploy the backend first: on an older server the app still works, but
other devices stay signed in.

### Google Play "What's new" (under 500 characters)

```
• Better account security: creating or resetting your password now signs you out on your other devices
• Clearer message when your record has no mobile number for a confirmation code
• Bug fixes and improvements
```

### Full notes

**Privacy and security**
- When you create or reset your password, your other devices are signed out. This phone stays signed
  in. Accounts that only manage a family member's record aren't signed out on other devices yet.
- Confirmation codes now go only to the mobile number on your own record. If your record has none,
  the app asks you to see the front desk.

## 1.1.2

1.1.1 plus one developer fix: the app no longer crashes after sign-in when run in Expo Go on
Android. `lib/notifications.ts` now uses `isRunningInExpoGo()`, because Expo Go 58 reports its
environment as `bare` and the old check never matched. Store builds took the same path before and
after, so patients won't see a difference.

No new native modules, permissions or backend changes. There is no over-the-air update, so this
reaches devices only through a new store build.

### Google Play "What's new" (under 500 characters)

```
• Bug fixes and improvements
```

### Full notes

**Also**
- Fixed a crash after sign-in that affected development testing only.

## 1.1.1

1.1.0 production build (Android build 6, commit f57bc35) plus one change: removes the
READ_MEDIA_IMAGES, READ_EXTERNAL_STORAGE and WRITE_EXTERNAL_STORAGE permissions. expo-screen-capture
adds them for its screenshot listener, which eMCR doesn't use, and Google Play flags
READ_MEDIA_IMAGES. The other notes below cover what build 6 added after the 1.1.0 notes were
written. Patients on 1.0.2 also get everything under 1.1.0.

Needs a new store build: moves to Expo SDK 58 and React Native 0.88. Deploy the backend first: the
queue "away" states and the text message switch both need it. On an older server the switch stays
hidden.

### Google Play "What's new" (under 500 characters)

```
• Choose English or Filipino on the welcome screen, before you sign in
• Filipino translation across the app
• Live queue: if you're at the lab or miss your call, the app shows that your place in line is saved
• Turn clinic text messages on or off in Notification settings
• Bug fixes and improvements
```

### Full notes

**Queue**
- If you step out to the lab, the queue screen says so and shows that your place in line is saved.
  When you're back, tell the front desk so you can rejoin the line.
- If you weren't there when you were called, the app tells you your place is saved and asks you to
  see the front desk.

**Language**
- Choose your language on the welcome screen, before you sign in.
- Filipino translation now runs across the app, including error messages.

**Notifications**
- New switch in Notification settings for reminders and updates by text message, from every clinic.
  Sign-in codes always arrive. The switch shows when your record has a mobile number.

**Also**
- Updated the app's underlying platform (Expo SDK 58, React Native 0.88).
- Removed photo and file permissions the app didn't use.

## 1.1.0

Needs a new store build: adds native modules (expo-local-authentication, expo-screen-capture,
expo-web-browser, expo-crypto, expo-localization). Deploy the backend first: payments, reschedule,
share links, waitlist, referrals, feedback, membership and the new reminder pushes all need it.

### Google Play "What's new" (under 500 characters)

```
• Pay your bills in the app with GCash, Maya, card or QR Ph
• Reschedule appointments, or join the waitlist when a doctor is fully booked
• Medicine reminders, visit history and vitals charts
• Share your health summary with a doctor through a link you can revoke
• View your records even when you're offline
• App Lock with your fingerprint, face or screen lock
• Now in Filipino
```

### Full notes

**Appointments**
- Reschedule an appointment to another time with the same doctor.
- When a doctor has no free slots, join the waitlist. If a slot opens, the clinic books it for you
  and lets you know.
- Reminders the day before your appointment now also arrive as notifications.

**Your records**
- Visit history: diagnoses, treatment plan and follow-up date from each visit.
- Vitals: blood pressure, weight, heart rate and more, charted over time.
- Referrals: where your doctor referred you, its status, and the referral letter.
- Share your health summary with another doctor. Choose how long the link works (24 hours, 7 days
  or 30 days), see how many times it was opened, and revoke it any time.
- Your recent records stay viewable when you're offline. They are encrypted on your phone and
  removed when you sign out.

**Medicines**
- Set reminders for the medicines on your prescriptions. The app suggests times from your
  prescription; you confirm them. Reminders don't show medicine names on your lock screen.
- Refill reminders arrive as notifications.

**Bills and membership**
- Pay bills in the app through your clinic's own payment account (GCash, Maya, card, GrabPay,
  QR Ph, or the clinic's bank or QR details), when your clinic offers it.
- Payment reminders arrive as notifications.
- Your membership card, with points, discount and member QR code.

**Privacy and security**
- App Lock: open eMCR with your fingerprint, face or screen lock (More → App Lock).
- Screenshots and screen recording are blocked while you're signed in, and the app is hidden in
  the recent-apps view.
- Prescription and health-summary PDFs now open inside the app instead of the browser.
- Fixed: signing out while the app was renewing your session could leave you signed in.

**Also**
- Tell your clinic how your visit went, right from the Home screen.
- New notification settings for follow-ups, prescription refills and payments.
- The app is now available in Filipino (More → Language).
- If the connection drops while booking, the app checks whether the booking went through before
  asking you to pick another time.
- The live queue says when its numbers are out of date.

## 1.0.2

### Google Play "What's new" (under 500 characters)

```
• Got an invite slip or text from your clinic? Tap "I have an invite from my clinic" to sign in with its code or link
• Sign in with your mobile number or login ID and a password
• Set your own password after your first sign-in
• Forgot your password? Reset it with an SMS code
• See your login ID anytime under More
• Bug fixes and improvements
```

### Full notes

**Clinic invites**
- Your clinic can now invite you to eMCR with a printed slip or a text message.
- Tap "I have an invite from my clinic", then scan or type the code on the slip, or just open the link from the text.
- eMCR sends an SMS code to the mobile number your clinic confirmed. Once you enter it, you're signed in with every record on the invite.

**Passwords and login IDs**
- Sign in with your mobile number or your login ID, plus your password.
- After your first sign-in, or if your clinic gave you a temporary password, you'll be asked to create your own password.
- Your login ID is shown once after you set your first password, and you can always find it under More.
- Forgot your password? Reset it with a one-time SMS code.

## 1.0.1

### Google Play "What's new" (under 500 characters)

```
• Sign in with your phone number and confirm your record with your name and birthdate
• Parents: add your children and family members, even without a record of your own
• Not on file yet? Request access and your clinic will get back to you
• Activate eMCR with the voucher code from your clinic, or scan its QR code
• Reminders before your activation expires
• Bug fixes and improvements
```

### Full notes

**Claim your record with your phone**
- After the SMS code, eMCR asks "Is this your record?" and confirms it with your first name and birthdate.
- Choose "No, it's someone I look after" to add a child or family member instead. Children under 18 are added right away. Adult relatives need the clinic's approval, and you'll see a "Waiting for the clinic" screen until it comes through.
- Parents and guardians can use eMCR to manage their family's records even if they have no records of their own.
- If the confirmation step takes too long, you'll be asked to confirm your phone number again with a new code. This is a security measure.

**Request access**
- If your clinic doesn't have your mobile number, search for the clinic and send an access request. Sign-in instructions only go to the contact details the clinic already has on file, or the clinic contacts you.

**Activation**
- Activate eMCR by entering the code on the voucher from your clinic, or by scanning the voucher's QR code.
- Each code adds one year. A renewal adds its year after the end of your current one.
- You'll get reminders by notification and SMS 30 days and 7 days before your activation ends, and on the day it ends. Tapping a reminder opens the Activate screen.

**Fixes**
- Clearer messages when a document can't be opened.

## 1.0.0 — first release

### Google Play "What's new" (under 500 characters)

```
Welcome to eMCR, your clinic records in your pocket.
• Sign in with your phone number, an SMS code, or the clinic's QR code
• Book, view and cancel appointments
• See your live place in the clinic queue and check in from your phone
• Join video consultations with your doctor
• View lab results, prescriptions, bills and documents
• Health summary of your records
• Manage family members' records from one account
• Notifications for appointments, results and queue updates
```

### Full notes

eMCR (Electronic MyClinic Record) is the patient app for clinics that use MyClinicSoft. This first release includes:

**Getting started**
- Sign in with email and password, a one-time SMS code, or the login QR code from your clinic.
- One account covers every MyClinicSoft clinic you visit.

**Appointments and visits**
- Book, view and cancel appointments.
- See your live position in the clinic queue and check in when you arrive.
- Join video consultations from the appointment screen.

**Your records**
- Lab results, prescriptions (with the e-prescription PDF), invoices and clinic documents.
- A health summary that pulls your records together.

**Family**
- Add family members and switch between their records.

**Notifications**
- Push notifications for appointments, lab results, queue updates and clinic messages. Tap one to open the related screen.
- Choose which notifications you get in Notification settings.

**Not included yet**
- Bills can be viewed but not paid in the app. Pay at the clinic.
