# Chandragiri web client and Cloudflare Worker

Run commands from the repository root unless noted in `../README.md`.

The static Next.js pages and Express API are deployed together with `npm run deploy`.
The API stores records in Google Cloud Firestore using a Cloudflare secret named
`FIRESTORE_SERVICE_ACCOUNT`. `JWT_SECRET` is also a Cloudflare secret. Neither
secret belongs in this folder or any `NEXT_PUBLIC_` setting.

`firestore.rules` is the production browser/mobile policy: deny direct access
to all documents. The API uses Google Cloud IAM and enforces the app roles.
The rules were published for the `chandragiri-estate` project. If they ever need
to be reapplied, run `npx firebase-tools deploy --only firestore:rules --project chandragiri-estate` from this directory after reviewing the rules.

Password hashing runs in a Cloudflare Durable Object because bcrypt exceeds
the CPU budget of a free Worker request. The `PASSWORD_HASHER` binding is
declared in `wrangler.toml` and created automatically by deployment.

Run `npm test` and `npm run build` at the repository root. The optional
production regression test needs the current account passwords supplied as
environment variables, then `npm --prefix backend run test:live`.
