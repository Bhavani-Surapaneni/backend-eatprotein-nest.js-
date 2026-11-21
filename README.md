# EatProtein API (NestJS)

A port of the CodeIgniter 4 API in `../eatprotein-api` to NestJS 12. The goal
is **the same HTTP contract**: same URLs, methods, headers, JSON shapes,
messages (typos included), status codes, and database writes. The mobile apps
and the admin panel should not need any change. The PHP code is untouched.

## Layout

```
src/
  main.ts                   HTTP server (IST clock, PHP-style query/body parsing, CORS)
  cli.ts                    cron jobs (replaces `php spark ...`)
  config/                   AppConfig: every setting from env (CI dotted names also accepted)
  common/
    http/                   legacy routing, reply envelopes, api-access-key guard, error filter
    database/               Knex + a CodeIgniter-Model emulation (allowedFields, timestamps, soft deletes)
    php/                    PHP semantics where they leak into responses (empty(), round(), dates, bcrypt $2y$)
    validation/, files/     CI validation rule sets, uploads into the shared writable/ folder
  modules/
    home, catalog, store, product, user, cart, order    legacy auto-routed controllers (/{Controller}/{method})
    notifications           FCM push, SMTP mail, Razorpay client (global)
    nutrition/              /nutrition/* : engine (pure, parity-tested), sources, services, http
    subscriptions/          /subscriptions/* : schedule, plans & payments, store side, scheduler
test/parity/                PHP-vs-TS harness for the nutrition engine
test/support/               Jest-only stand-in for @nestjs/common (ESM-only in v12)
```

Legacy controllers keep CodeIgniter's auto-routing (`/Product/getProducts/…`,
any HTTP verb reaches the handler, which answers 405 the legacy way). The
nutrition and subscription APIs use their explicit route tables.

## Running

```bash
npm ci
cp .env.example .env        # fill in DB, API_ACCESS_KEY, secrets
npm run build
npm start                   # node dist/main.js
```

Cron (replaces the two spark commands):

```cron
*/10 * * * *  cd /srv/eatprotein-api-nest && node dist/cli.js subscriptions:schedule
* * * * *     cd /srv/eatprotein-api-nest && node dist/cli.js nutrition:autofill 50
```

The process sets `TZ=Asia/Kolkata`, as the PHP front controller did. Uploads
read and write the PHP `api/writable` folder (`WRITABLE_PATH`), so both
stacks can run side by side during the cutover.

## Testing

```bash
npm run lint      # tsc --noEmit
npm test          # Jest: ports of tests/Unit/** (68 tests)
```

Nutrition engine parity with PHP (400 fixtures; needs PHP 8 on PATH):

```bash
cd test/parity
node fixtures.js > fixtures.json
php engine-harness.php fixtures.json health > php.json
npx ts-node --transpile-only engine-harness.ts fixtures.json health > ts.json
node compare.js php.json ts.json      # "identical"; repeat with text / calc
```

HTTP behaviour was smoke-tested against MySQL 8 with the repo's
`app/Database/*.sql` nutrition/subscription schemas plus minimal stand-ins for
the legacy shop tables (no full legacy schema was available). **Before
cutover, run the API against a copy of the production schema**
(`mysqldump --no-data`) and replay real app traffic against both stacks.

## Cutover

1. Deploy beside PHP, same DB and `writable/`, behind the same reverse proxy.
2. Shadow or canary per path prefix (e.g. `/nutrition`, `/subscriptions`
   first, then the legacy controllers), comparing responses.
3. Switch the proxy; keep PHP deployable for rollback (no schema changes were made).

## Deliberate differences from the PHP API

Behaviour was kept identical unless listed here. Items marked ★ were product
decisions (2026-11-20): the three endpoints stay unported (the admin panel
does not call them), and `sendNotification` no longer returns the token.

| Area | PHP | NestJS |
|---|---|---|
| ★ `dumpStorePrices`, `Order/updateOrderShare`, `Order/sendMailTest` | debug/maintenance endpoints | not ported (404) |
| ★ `User/sendNotification` | returned the FCM OAuth token in `status` | returns `true`; token never leaves the server |
| Push / mail failures | could abort the request | logged, request still succeeds |
| SMTP password, order e-mail recipients | hard-coded | env (`SMTP_*`, `ORDER_EMAIL_TO`) |
| Model `update()` with no id | updated **every row** | refused (500, logged) |
| SQL built from request values | concatenated (injectable) | bound parameters, same results |
| Unknown route | CodeIgniter HTML 404 page | JSON envelope, `404 - File Not Found` |
| Unhandled error (500) | empty body, `text/html` | same status, JSON envelope `Something went wrong; try again` |
| Nutrition JSON numbers | `25.0` for whole floats | `25` (same value; JS number formatting) |
| Concurrency locks (`GET_LOCK`) | one PHP connection | pinned to one pooled connection per lock |
| Rate limit (`nutrition/protein-calculator`, `nutrition/targets`) | CI throttler in file cache | same token bucket, in memory (per process) |
| Family photo size limit | `min(5 MB, upload_max_filesize)` | 5 MB |

Kept on purpose although they look like bugs (clients may depend on them):
`StoreLike/*` answers 500 (the PHP model class is misnamed);
`StoreRating`/`StoreRecent` lists and `Home/getInfo` always answer 500;
keyword searches without `keyword`, and distance queries with missing or
non-numeric coordinates, answer 500 (PHP's SQL/TypeError); the cart's
coupon-type query stays invalid (500); `PriceShare` saves `referrerBbonus` as
null (field-name typo); offset 0 means "no limit" in the legacy list endpoints.
Each is marked in the code; fixing them is a one-line change once the apps are
checked.

## Notes for maintainers

- `LEGACY_SILENT_DB_ERRORS=true` reproduces production PHP, where model write
  errors were swallowed. New code (nutrition, subscriptions) always reports errors.
- Columns come back as strings (as mysqli did); numbers that PHP printed from
  the DB are inlined into SQL as literals to keep MySQL's decimal scale.
- Nutrition tokens are HS256 JWTs compatible with php-jwt: with the same
  `NUTRITION_JWT_SECRET`, sessions survive the switch.
