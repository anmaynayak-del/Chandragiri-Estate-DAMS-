# Notifications Setup (Free Cloudflare schedule)

This app now supports two protected types of push notification:

- An administrator can type and send a custom message to every registered device.
- A Cloudflare Worker checks attendance at **12:00 PM** and **6:00 PM IST**. It sends the reminder only while no attendance has been saved for that day. Therefore, recording any attendance after the noon reminder prevents the 6 PM reminder.

Firebase Cloud Messaging delivers the notifications. It is free. The two schedules run on the Cloudflare Workers Free plan, so **do not upgrade Firebase to Blaze** for this feature and **GitHub is not required**.

## What remains protected

- The VAPID key used in the Admin Panel is a public browser key; it is safe to enter there.
- The Firebase service-account JSON is private. It is stored only as a Cloudflare encrypted secret. Never paste it into the app, Firestore, a spreadsheet, GitHub, or this chat.
- The Worker accepts a custom-send request only from your configured live app address and only after verifying that the sender is signed in as a Firebase administrator.
- The Worker only reads the existing `appData/masterState.attendance` data. It never edits, deletes, or migrates your farms, workers, attendance, or payments.

## One-time setup

### 1. Firebase: create the public browser key

1. Open **Firebase Console -> Project settings -> Cloud Messaging**.
2. Under **Web configuration**, create/select a Web Push certificate and copy the public VAPID key.
3. Keep this copied for step 5. Do not share any private Firebase credential.

### 2. Google Cloud: create a dedicated sender identity

Use a separate service account instead of your personal Google account.

1. From Firebase, open **Project settings -> Service accounts -> Manage service account permissions**. This opens Google Cloud for the same `changragiri-estate` project.
2. Go to **IAM & Admin -> Service Accounts -> Create service account**. Example name: `chandragiri-notification-worker`.
3. Grant it these project roles:
   - **Cloud Datastore User** (read the attendance document and create the once-per-slot marker)
   - **Firebase Cloud Messaging API Admin** (send notifications through FCM)
4. Open that new service account -> **Keys -> Add key -> Create new key -> JSON**, then download the JSON file.
5. Keep that downloaded JSON private. Do not open it in this project or paste its contents anywhere except the local Cloudflare secret prompt in the next step.

### 3. Cloudflare: deploy the scheduler Worker

Create/sign in to a free Cloudflare account if you do not already have one. No GitHub repository is involved. On this computer, open PowerShell and run:

```powershell
cd "C:\Users\anmay\Desktop\Chandragiri app final\notification-worker"
npx wrangler login
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT
```

When it asks for the secret value, open the downloaded JSON locally, paste the **entire JSON** into PowerShell, then submit it. It becomes an encrypted Cloudflare secret; it is not stored in this repository.

Next, set the exact HTTPS address where users open this app. It must have no trailing slash. For example, if your app opens at `https://farm.example.pages.dev`, enter exactly that:

```powershell
npx wrangler secret put ALLOWED_ORIGIN
```

Then deploy:

```powershell
npx wrangler deploy
```

Copy the Worker address printed by Wrangler. It looks similar to `https://chandragiri-notifications.<your-account>.workers.dev`.

The Worker configuration already contains the two schedules in UTC:

- `30 6 * * *` = 12:00 PM IST
- `30 12 * * *` = 6:00 PM IST

### 4. Deploy this updated website normally

Deploy the changed project files using your existing website deployment method. The updated app, service worker, security rules, and `notification-worker` folder must be included. The Worker is deployed separately using step 3.

Deploy the Firestore rules from the Firebase Console or Firebase CLI so the new notification settings and device-token paths follow the supplied rules. This changes only access rules; it does not change your existing database documents.

### 5. Finish inside the app

1. Sign in as an administrator.
2. Open **Admin Panel -> Notifications**.
3. Paste the public VAPID key from step 1.
4. Paste the Worker URL from step 3.
5. Keep automatic reminders enabled and select **Save notification settings**.
6. On each user's device: sign in once, open **My Profile**, select **Enable notifications on this device**, and allow the browser notification prompt.

You can now type a title and message under **Admin Panel -> Notifications** and send it to all registered devices.

## Delivery behavior

- If a device is offline when Firebase receives the notification, Firebase retains it temporarily and tries again when the device reconnects: up to 24 hours for the automatic reminders and up to 7 days for a custom admin message.
- Delivery still cannot happen if the app/browser notification permission is blocked, the browser/app is removed, or the device registration has expired.
- Tapping the notification opens the Attendance page.

## Database safety

The existing `appData/masterState` document is read only. The feature adds only these new documents:

- `appSettings/notificationConfig` — public VAPID key, Worker URL, and reminder setting.
- `pushDevices/{username}/devices/{deviceId}` — the signed-in user's browser notification token.
- `notificationMeta/attendance-reminder-{date}-{slot}` — a small record that prevents duplicate automatic reminders.

It does not modify your farms, workers, attendance values, payment records, Google Sheets data, or existing user records.
