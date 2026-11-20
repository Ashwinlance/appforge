# AppForge – MCP access for AI assistants

AppForge has an [MCP](https://modelcontextprotocol.io) server, so AI assistants (Claude Desktop, Claude Code, other MCP clients and agents) can work with your apps. They can look up data, summarise it, and create or update records.

- **Address:** `https://your-appforge/api/mcp` (Streamable HTTP transport; each request is answered directly).
- **Sign-in:** your personal API key (My account → API key), sent as `Authorization: Bearer <key>`.
- **Permissions:** everything happens as you. Your app access, role, record rules, hidden fields and the published version (#41) all apply. Field validation and the form's workflows run, record history shows your name, and changes made through MCP are noted in the audit log.

## Tools

| Tool | What it does |
|---|---|
| `list_apps` | Your apps, their forms and record counts |
| `describe_form` | A form's fields (link name, label, type, choices, mandatory, lookup target) and what you may do |
| `search_records` | Conditions (`=`, `contains`, `>`, `between`, `in`, `before`/`after`/`on` for dates…), free-text search, sorting, paging (up to 100 per call). Lookups come back as `{id, title}`. |
| `summarize_records` | Count / sum / average / min / max, optionally grouped by a field (dates by day, week, month or year) |
| `get_record` | One record |
| `create_record` | Add a record. Lookups accept the linked record's id or its title. |
| `update_record` | Change some fields of a record |
| `delete_record` | Delete a record (marked as destructive, so clients ask before using it) |

## Connecting

**Claude Code**
```bash
claude mcp add --transport http appforge https://your-appforge/api/mcp --header "Authorization: Bearer YOUR_KEY"
```

**Clients configured with JSON**
```json
{ "mcpServers": { "appforge": { "type": "http", "url": "https://your-appforge/api/mcp", "headers": { "Authorization": "Bearer YOUR_KEY" } } } }
```

Use HTTPS outside your own computer: the API key travels with every request. Revoke the key on My account to cut access immediately.

## Security notes

- Requests from web pages on other sites are refused (Origin check). This also protects a server on `localhost` from DNS-rebinding attacks.
- Each person is limited to 600 MCP requests a minute.
- Portal (customer) accounts cannot use MCP.

## Tested

`tests/mcp.test.js` connects with the official MCP client SDK (`@modelcontextprotocol/sdk`), lists the tools and calls each one. It also checks permissions, hidden fields, workflows, record history, authentication, revoked keys, other-site requests and protocol errors.
