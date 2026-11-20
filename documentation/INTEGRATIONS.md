# AppForge – integrations

Builders manage integrations at **Build → Integrations**.

## Incoming webhooks

Other systems add records by sending JSON to a secret address:

```bash
curl -X POST https://your-appforge/api/hooks/<id> \
  -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
  -d '{"contact":{"name":"Asha","email":"asha@example.com"}}'
```

- **Sign the request in one of these ways:**
  - `Authorization: Bearer <token>`, or `?token=<token>` in the address.
  - An HMAC signature: `X-AppForge-Signature: sha256=<hex HMAC-SHA256 of the raw body, keyed with the token>`. The token itself is then never sent.
- **The token is shown once,** when the webhook is created. Only a hash, plus an encrypted copy for checking signatures, is stored.
- **Body:** one JSON object, or an array of up to 100.
- **Mapping:** each field takes a path in the JSON (`contact.email`), or `=text` for a fixed value. With no mapping, JSON keys matching field names or labels are used.
- **Records are created as the webhook's creator.** Their permissions, the form's validation and the form's workflows all apply, and record history shows "*name* (webhook *name*)".
- **Limits:** 120 calls a minute per webhook. The last 50 calls are logged (Log button). Webhooks can be turned off or deleted.

## Connections

How an app signs in to other services:

| Kind | Use |
|---|---|
| OAuth 2.0 | Google, Microsoft 365, GitHub or any OAuth 2.0 service. Authorization code flow with PKCE and a one-time state; access tokens are refreshed automatically. |
| API key | A key sent in a header you choose (e.g. `X-API-Key`), optionally with a prefix |
| Bearer token / User name + password | Other APIs |
| Webhook address | Slack or Microsoft Teams incoming webhooks (the address is the secret) |

- **Secrets and tokens are encrypted at rest** with AES-256-GCM. The key comes from `SECRETS_KEY` (32 bytes, base64), or otherwise `DATA_DIR/secret.key`, created on first use and readable only by the service account.
- **Back up the key separately from the database.** Database backups deliberately do not include it, so a stolen backup can't be decrypted. Without the key, connections must be set up again after a restore on another machine.
- **Secrets are never sent to browsers,** and app users can't see them: workflows refer to connections by name only.
- **Each connection only signs requests to its own base address,** so a token can't be sent elsewhere.
- **All outgoing calls refuse private and internal addresses** (SSRF protection). `ALLOW_PRIVATE_WEBHOOKS=true` allows them, for local testing only.
- **OAuth setup:** register this redirect address with the service: `https://your-appforge/api/connections/callback` (uses `APP_URL`).

## Connector actions in workflows

| Action | What it does |
|---|---|
| Post to Slack / Post to Microsoft Teams | Sends a message (with `{{Field}}` placeholders) through a webhook-address connection |
| Call an API (connection) | `GET/POST/PUT/PATCH/DELETE` to a path under the connection's base address. Takes a JSON body template, in which a value that is only `"{{Field}}"` keeps its type. **Save from the answer** writes values from the response into the record (e.g. `Ref=id`). |

These actions run after the record is saved, and their result appears in the workflow's **Recent runs**. Outgoing webhooks (#13) still work as before.

## Tested

`tests/integrations.test.js` and `tests/integrationsui.test.js` run against local mock services:
- **OAuth 2.0:** a mock provider that checks the PKCE challenge, issues tokens and refreshes them.
- **APIs:** a mock API that requires the connection's credentials.
- **Slack:** a mock Slack webhook.
- **Security:** encryption at rest, the base-address lock and SSRF blocking.

No real Slack, Google or Microsoft accounts were used. Connecting those needs your own webhook address or OAuth client.
