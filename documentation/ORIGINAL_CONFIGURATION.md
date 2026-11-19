# Original project configuration (baseline before the completion mission)

Recorded 2026-11-19 19:16 when the project was secured on the Desktop.

## Where it came from
- Original location: `E:\project\AppForge` (left in place, untouched).
- Verified backup: `backups\appforge-original-20261119-191513.zip` – every file was extracted and compared by SHA-256 (0 mismatches).
- Working copy: `source\` (also checksum-verified, 0 mismatches).

## Files at baseline
| File | Bytes | SHA-256 (prefix) |
|---|---|---|
| appforge.db | 131072 | `BE585235A1C529F6…` |
| appforge.html | 131177 | `6CE6ED179420BE09…` |
| generator.js | 30939 | `081EF4550BA27E5A…` |
| package-lock.json | 4116 | `86D085CDB89AFB09…` |
| package.json | 369 | `AFFA90D0F806A273…` |
| server.js | 73609 | `69D57A56F008FF8F…` |
| tests\bugfixes.test.js | 8823 | `C163D4883AC8FA0D…` |

## Runtime
- Node.js v24.20.0 (needs >= 22.13 for the built-in `node:sqlite`).
- Database: SQLite file `source\appforge.db` (WAL mode). At baseline it held 0 apps, 0 records, 0 users.
- Server: `node server.js` – listens on `HOST`:`PORT` (default 127.0.0.1:5178).

## Dependencies at baseline
| Package | Version range |
|---|---|
| @anthropic-ai/sdk | ^1.10.0 |
| nodemailer | ^10.6.0 |
| zod | ^4.6.7 |

## Environment variables understood at baseline
| Variable | Default | Purpose |
|---|---|---|
| PORT | 5178 | HTTP port |
| HOST | 127.0.0.1 | Bind address |
| DB | appforge.db next to server.js | SQLite database file |
| SMTP_HOST / SMTP_PORT / SMTP_SECURE / SMTP_USER / SMTP_PASS | none / 587 / false | Outgoing mail |
| MAIL_FROM | AppForge <no-reply@localhost> | Sender address |
| APP_URL | http://HOST:PORT | Base URL used in emails |
| AI_PROVIDER | ollama | `ollama` or `anthropic` |
| OLLAMA_HOST / OLLAMA_MODEL | http://127.0.0.1:11434 / qwen2.5:3b | Local AI model |
| ANTHROPIC_API_KEY | – | Only for AI_PROVIDER=anthropic |
| ALLOW_PRIVATE_WEBHOOKS | false | Let webhooks reach private addresses (testing only) |

## Test status at baseline
`npm test`: 12 tests, 12 passed (bug-fix regression suite for B2–B8).
