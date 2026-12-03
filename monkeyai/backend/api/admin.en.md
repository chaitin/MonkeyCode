# MonkeyAI Admin API developer reference

Use this guide to find an operation and see how to call it. For the full contract, open the [Admin OpenAPI specification](./admin.yaml) on this branch and find the exact path and method under `paths`. Resolve shared schemas, parameters, responses, and security schemes under `components`. The [Chinese API notes](./README.md) cover additional behavior and related protocols. This reference indexes all 218 operations declared in the Admin specification, including the few related routes outside `/api/admin/v1`.

[Authentication](#authentication-and-access) · [Requests and errors](#requests-responses-and-errors) · [Examples](#common-workflows) · [Operation index](#operation-index) · [Contract notes](#contract-and-implementation-notes)

## Authentication and access

Use your MonkeyAI instance's origin as the base URL. Use HTTPS when sending credentials, and keep cookies, automation secrets, and upstream provider keys out of URLs, source code, and logs.

| Credential | Send it as | Where it applies |
| --- | --- | --- |
| Admin browser session | `Cookie: monkeyai_session=<session>` | Normal console access. The browser sends the HttpOnly cookie after sign-in. The route still checks the account's role. |
| Admin automation token | `X-MK-API-TOKEN: <admin-token-secret>` | Admin automation on routes that accept it. Send the raw secret, without a `Bearer` prefix. Authorization follows the token creator's current account status and role; creating a token does not grant new privileges. |
| Browser session for self-service | The same `monkeyai_session` cookie | The four profile operations under `/api/auth/v1/profile` work for any valid browser session, not just an administrator. Profile writes also need `X-CSRF-Token` from the profile GET; if you send an `Origin`, it must match the instance's public origin. After a password change, use the new cookie and CSRF token from the response. |
| Knowledge-base image access | Browser cookie **or** `Authorization: Bearer <agent-access-token>` | Only for the indexed content-image read at `/api/kb/{id}/assets/{name}`. Access to the knowledge base is checked on each read. If an Authorization header is supplied, the implementation takes the Agent-auth path. |

Most console operations require a **global administrator** (stored role `admin`). A signed-in **group supervisor** (web role `group_admin`) can use the shared and scoped GET operations marked **Shared** and **Scoped** in the [operation index](#operation-index). Scoped reads are limited to current managed employees in the supervisor's groups and descendant groups; some fields are omitted. For example, supervisors do not receive request parameters, target IDs, or error details in audit results. The shared user and group lists are not the same as a scoped member-detail read. For a scoped user candidate search, pass `scope=managed`; only global admins can request `include_deleted=true`. The fallback environment list is scoped; an installed environment module can provide its own route and authorization rules.

If `X-MK-API-TOKEN` is present on an Admin-auth route, a bad token gets `401` even if the request also carries a valid cookie. An expired or disabled token, or one whose creator is no longer active, is invalid. Token management at `/api/admin/v1/admin-tokens` is **global-admin browser-session only** and rejects cross-site requests. Create a token with a `name` (1–80 characters) and `expires_on` (an eligible Shanghai calendar date in `YYYY-MM-DD` format). The `201` response contains `token` metadata and the one-time `secret`. Rotation returns a replacement secret and invalidates the old one; enabling a token does not renew it. The list never returns secrets. Agent OAuth access tokens and the model/MCP invocation keys are not Admin automation tokens.

The public sign-in, branding, capabilities, and versioned avatar routes do not take an Admin credential. The connector OAuth callback validates its authorization transaction and OAuth state. The internal AnyDoc image callback instead requires a server-issued signed `token` query parameter and checks the initiating user's current write permission; it is not a general-purpose upload endpoint.

## Requests, responses, and errors

- Replace each `{placeholder}` with the required path value; many IDs are UUIDs. Send `Content-Type: application/json` for JSON bodies. Use the content type listed by the operation for multipart uploads, raw image bytes, or downloads.
- Success responses are specific to each operation: a resource object, a list, a status object, binary data, a redirect, or no body for `204 No Content`. There is no common success wrapper. Check the operation's status, headers, and schema before decoding.
- For revision-protected writes, send the current `ETag` as `If-Match`, including its quotes. Read the specific operation's contract instead of assuming every mutation requires it. On `412`, re-read the resource and reconcile your changes before retrying.
- Most JSON errors use `{"error":{"code":"…","message":"…"}}`; some include `error.references` for recovery. Branch on the HTTP status and `error.code`, not the localized message. Use `Accept-Language: en-US` for English; the server supports English and Simplified Chinese, with `zh-CN` as the fallback when no supported language is selected. On localized errors, check `Content-Language` and retain the trace ID appended to the message when present. Callbacks, downloads, and router-level errors need not use this JSON shape.

| HTTP status | What to check |
| --- | --- |
| `400` | Validate the request shape, required fields, and filter values. |
| `401` | Sign in again, or check the explicit automation token; an invalid token does not fall back to the cookie. |
| `403` | Check role, scope, credential type, and operation-specific restrictions. |
| `404` | Check the ID and visibility. Some scoped reads deliberately hide out-of-scope resources. |
| `409` | Inspect the operation's error code, such as `user_exists` when creating a member. |
| `412` / `428` | Where required, the revision did not match or `If-Match` was missing. |
| `429` | A rate limit applies, for example on email-code requests; follow `Retry-After` when present. |
| `502` / `504` | Where declared, the upstream service failed or timed out. Do not blindly replay a write. |

### Pagination

| Pattern | Examples and stopping rule |
| --- | --- |
| `page`, `page_size`, `total` | Audits start at page 1, default to 20 per page, and allow up to 500. Use `total` as the count of matching records. |
| `page`, `page_size`, `has_next` | Task and conversation history start at page 1, default to 20, and allow up to 500 per page. They do not return `total`. Billing entries also use `has_next`; follow the endpoint's own filter and page-size rules. |
| `cursor`, `limit`, `next_cursor` | Rules and knowledge bases default to 200 per request, with `limit` between 1 and 500. Omit `cursor` on the first request, then pass back the returned `next_cursor` unchanged with the same filters. Stop when it is empty. Other cursor-based endpoints may use different limits. |
| Endpoint-specific | Environment and environment-operation lists have a page size of at most 100; do not assume a count or `has_next` field. The users route returns `users` without search parameters, or `items` and `has_next` for a candidate search (`limit` defaults to 20, range 1–50). Candidate search does not use numbered pages. |

## Common workflows

The requests below are examples, not live credentials or responses. Use your own instance origin and replace placeholder values. Response headers are shown only when relevant.

### Sign in with a password

Requires an active global admin account and enabled password sign-in. Supply both `email` and `password`. For email-code sign-in instead, request a code with `purpose: "login"` via `POST /api/auth/v1/email/code`, then submit `email` and `code` to `POST /api/auth/v1/admin/email/login`; that admin endpoint does not create accounts.

~~~http
POST /api/auth/v1/admin/login
Content-Type: application/json
Accept-Language: en-US

{"email":"admin@example.com","password":"<admin-password>"}
~~~

~~~http
HTTP/1.1 200 OK
Set-Cookie: monkeyai_session=<session>; Path=/; HttpOnly; Secure; SameSite=Lax
Content-Type: application/json

{"id":"11111111-1111-4111-8111-111111111111","name":"Example Admin","email":"admin@example.com","role":"admin","status":"active","joined_at":"2026-01-15T10:00:00Z"}
~~~

On a failed credential check, the implementation returns `401 invalid_credentials`; if password sign-in is disabled, it returns `403 method_disabled`. The successful example assumes HTTPS. A group supervisor uses an existing browser session from the regular sign-in flow, not either admin-only sign-in endpoint.

### Create a regular member

Send `name`, `email`, and `role`. With `role: "user"`, the server generates a 16-character initial password and ignores any supplied password. With `role: "admin"`, the contract requires a password of at least 12 characters. To add the member directly to existing groups, supply their UUIDs in the optional `group_ids`; do not use the virtual root group ID.

~~~http
POST /api/admin/v1/users
X-MK-API-TOKEN: <admin-token-secret>
Content-Type: application/json
Accept-Language: en-US

{"name":"Example Member","email":"member@example.com","role":"user"}
~~~

~~~http
HTTP/1.1 201 Created
Cache-Control: no-store
Content-Type: application/json

{"id":"22222222-2222-4222-8222-222222222222","name":"Example Member","email":"member@example.com","role":"user","status":"active","joined_at":"2026-01-15T10:00:00Z","initial_password":"<initial-password>"}
~~~

Handle `initial_password` as a secret. The API returns it only on creation; do not log it or keep it in client storage. An email already in use returns, for example:

~~~http
HTTP/1.1 409 Conflict
Content-Type: application/json

{"error":{"code":"user_exists","message":"An account with this email address already exists. [trace_id: 0123456789abcdef0123456789abcdef]"}}
~~~

### Read a page of task history

No query parameters are required. This request filters by user UUID and illustrates a page with no matches or no further results. Use `has_next` to decide whether to increment `page`; do not look for `total`. For a time filter, `from` is inclusive and `until` is exclusive; include a time zone.

~~~http
GET /api/admin/v1/statistics/history?user_id=22222222-2222-4222-8222-222222222222&page=1&page_size=20
X-MK-API-TOKEN: <admin-token-secret>
Accept-Language: en-US
~~~

~~~http
HTTP/1.1 200 OK
Cache-Control: private, no-store
Content-Type: application/json

{"items":[],"page":1,"page_size":20,"has_next":false}
~~~

### Update a system rule without overwriting another edit

Read the rule with `GET /api/admin/v1/rules/{id}` and copy the returned `ETag` verbatim. The update requires the rule UUID, `If-Match`, and both `name` and `content`. This example updates a rule whose grants are already empty. Consult `RuleInput` and `RuleResource` in [OpenAPI](./admin.yaml) before changing grants or tags.

~~~http
PUT /api/admin/v1/rules/33333333-3333-4333-8333-333333333333
X-MK-API-TOKEN: <admin-token-secret>
If-Match: "1"
Content-Type: application/json
Accept-Language: en-US

{"name":"Review changes","content":"Explain the impact of every change."}
~~~

~~~http
HTTP/1.1 200 OK
ETag: "2"
Content-Type: application/json

{"id":"33333333-3333-4333-8333-333333333333","name":"Review changes","content":"Explain the impact of every change.","revision":2,"ownership_type":"system","grants":[]}
~~~

~~~http
HTTP/1.1 412 Precondition Failed
Content-Type: application/json

{"error":{"code":"revision_conflict","message":"The resource has changed. Refresh and try again. [trace_id: 0123456789abcdef0123456789abcdef]"}}
~~~

## Operation index

Paths are shown exactly as in [OpenAPI](./admin.yaml). For an operation's required inputs, supported content types, success schemas, and declared error responses, search for its exact path there and select the method. **Shared** and **Scoped** mark GETs available to group supervisors as described in [Authentication and access](#authentication-and-access). Unmarked console operations normally require a global administrator.

### Sign-in, profile, and public instance information

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/auth/v1/methods` | Read the public password and email-code sign-in settings. |
| `GET` | `/api/auth/v1/capabilities` | Read the features available on this instance. |
| `GET` | `/api/auth/v1/branding` | Read public product and workspace branding. |
| `GET` | `/api/auth/v1/branding/logo` | Read the public brand logo. |
| `POST` | `/api/auth/v1/email/code` | Request an email code for sign-in or password reset. |
| `POST` | `/api/auth/v1/email/reset-password` | Reset a password using an email code issued for password reset. |
| `POST` | `/api/auth/v1/admin/login` | Sign a global administrator in with a password and set the session cookie. |
| `POST` | `/api/auth/v1/admin/email/login` | Sign a global administrator in with an email code and set the session cookie. |
| `GET` | `/api/auth/v1/profile` | Read your own profile and obtain its CSRF token. |
| `PUT` | `/api/auth/v1/profile/avatar` | Upload your own custom avatar as image bytes. |
| `DELETE` | `/api/auth/v1/profile/avatar` | Remove your custom avatar and restore the fallback avatar. |
| `POST` | `/api/auth/v1/profile/password` | Change your password and rotate the current session and CSRF token. |
| `GET` | `/api/auth/v1/avatars/{userID}/{avatarID}` | Read a user's current custom avatar by user ID and avatar version. |

### Admin automation tokens and API discovery

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/v1/admin-tokens` | List this instance's admin automation token metadata without secrets or hashes. |
| `POST` | `/api/admin/v1/admin-tokens` | Issue an automation token under the signed-in administrator and return its secret once. |
| `PATCH` | `/api/admin/v1/admin-tokens/{id}/expiry` | Renew a token from the later of its old expiry or the current time, without changing its secret or enabled state. |
| `POST` | `/api/admin/v1/admin-tokens/{id}/rotate` | Atomically replace a token's secret without changing its owner, name, status, or expiry. |
| `PATCH` | `/api/admin/v1/admin-tokens/{id}/status` | Disable or re-enable a token without changing its expiry. |
| `DELETE` | `/api/admin/v1/admin-tokens/{id}` | Delete an automation token while retaining its audit events. |
| `GET` | `/api/admin/v1/openapi/admin.yaml` | **Shared.** Download the serving instance's Admin OpenAPI YAML. |

### Members and groups

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/v1/users` | **Shared.** List members or search for matching user candidates. |
| `POST` | `/api/admin/v1/users` | Create a member and optionally add them to groups in the same request. |
| `GET` | `/api/admin/v1/users/{userID}` | **Scoped.** Read a member profile by user ID. |
| `DELETE` | `/api/admin/v1/users/{userID}` | Delete the specified member account. |
| `POST` | `/api/admin/v1/users/{userID}/reset-password` | Reset a member's password as a global administrator. |
| `GET` | `/api/admin/v1/groups` | **Shared.** List member groups. |
| `POST` | `/api/admin/v1/groups` | Create a group under the specified parent, or at the top level. |
| `POST` | `/api/admin/v1/groups/move` | Move a batch of groups or members. |
| `PATCH` | `/api/admin/v1/groups/{groupID}` | Rename a group or change its parent. |
| `DELETE` | `/api/admin/v1/groups/{groupID}` | Delete the specified group. |
| `PUT` | `/api/admin/v1/groups/{groupID}/members` | Replace the group's direct membership list. |
| `PUT` | `/api/admin/v1/groups/{groupID}/supervisors` | Replace the group's supervisor list. |

### Instance settings, approvals, and audit

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/v1/settings` | Read the administrator settings exposed by the service. |
| `PATCH` | `/api/admin/v1/settings/authentication` | Replace the email-domain allowlist for automatic registration. |
| `GET` | `/api/admin/v1/settings/branding` | Read the administrative branding settings. |
| `PUT` | `/api/admin/v1/settings/branding` | Update the product and workspace names and optionally replace or reset the logo. |
| `PUT` | `/api/admin/v1/settings/branding/logo` | Upload or replace the brand logo. |
| `DELETE` | `/api/admin/v1/settings/branding/logo` | Remove the custom logo and restore the default. |
| `GET` | `/api/admin/v1/settings/mcp` | Read the MCP network access settings. |
| `PUT` | `/api/admin/v1/settings/mcp` | Save the blocked IP ranges for MCP. |
| `GET` | `/api/admin/v1/settings/model_network` | Read the model network access settings. |
| `PUT` | `/api/admin/v1/settings/model_network` | Save the blocked IP ranges for models. |
| `GET` | `/api/admin/v1/settings/proxies` | Read the system network proxy configuration. |
| `PUT` | `/api/admin/v1/settings/proxies` | Save the system network proxy configuration. |
| `POST` | `/api/admin/v1/settings/email/test` | Send a test email using the saved SMTP settings. |
| `GET` | `/api/admin/v1/settings/client_access_policy` | Read the client sign-in and token-renewal policy. |
| `PATCH` | `/api/admin/v1/settings/client_access_policy` | Atomically change the sign-in and token-renewal switch for one client type. |
| `GET` | `/api/admin/v1/settings/member_resource_policy` | Read client-side write and sharing policies for the six resource types. |
| `PATCH` | `/api/admin/v1/settings/member_resource_policy` | Atomically change one resource policy without replacing the others. |
| `GET` | `/api/admin/v1/approvals` | List pending and resolved approval requests. |
| `GET` | `/api/admin/v1/approvals/{id}` | Read redacted approval details and a preview of the proposed change. |
| `POST` | `/api/admin/v1/approvals/{id}/decision` | Approve or reject a pending request. |
| `GET` | `/api/admin/v1/audits` | **Scoped.** Search the audit log with actor, time, and other filters. |

### Billing, quotas, and invocation keys

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/v1/billing/settings` | Read billing policy and remote connection status without exposing certificates or private keys. |
| `PATCH` | `/api/admin/v1/billing/settings/{section}` | Update one billing-settings section, such as pricing, cycle, mode, cloud-desktop billing, or remote connection configuration. |
| `GET` | `/api/admin/v1/billing/quotas` | Read member and group quotas and the source of inherited quotas. |
| `PUT` | `/api/admin/v1/billing/quotas` | Update group quotas in bulk for the next billing cycle. |
| `POST` | `/api/admin/v1/billing/quotas/reset` | Reset the current-cycle quotas for the selected groups or members immediately. |
| `GET` | `/api/admin/v1/billing/accounts/{userID}` | Read a member's current-cycle credit account. |
| `POST` | `/api/admin/v1/billing/accounts/{userID}/adjustments` | Apply an idempotent adjustment to a member's current-cycle credits. |
| `PUT` | `/api/admin/v1/billing/accounts/{userID}/wallet` | Verify and bind a member's Baizhi Cloud wallet identity, provided there are no pending remote transactions. |
| `GET` | `/api/admin/v1/billing/entries` | **Scoped.** Page through immutable credit ledger entries. |
| `GET` | `/api/admin/v1/billing/summary` | Summarize charges and refunds for the selected filters. |
| `GET` | `/api/admin/v1/billing/reconciliation` | Find unfinished transactions, ledger discrepancies, and legacy configuration migration issues. |
| `GET` | `/api/admin/v1/billing/transactions/{id}` | Read a billing transaction's usage, price snapshot, ledger entries, and wallet records. |
| `POST` | `/api/admin/v1/billing/transactions/{id}/retry` | Retry settlement of a pending transaction whose usage is known. |
| `POST` | `/api/admin/v1/billing/transactions/{id}/resolve` | Resolve a transaction with an unknown outcome using verified evidence. |
| `POST` | `/api/admin/v1/billing/transactions/{id}/refund` | Reverse a locally settled charge in full, at most once per transaction. |
| `GET` | `/api/admin/v1/api-keys` | List model and MCP invocation-key metadata. |
| `DELETE` | `/api/admin/v1/api-keys/{keyID}` | Revoke an invocation key as an administrator. |

### Usage analytics and session history

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/v1/statistics/models/overview` | **Scoped.** Read model runtime metrics, the 24-hour message distribution by model, and 90-day trends. |
| `GET` | `/api/admin/v1/statistics/realtime` | Read real-time runtime statistics. |
| `GET` | `/api/admin/v1/statistics/session-reporting/sessions/overview` | **Scoped.** Read the session analytics overview, including totals, trends, model usage, and message outcomes. |
| `GET` | `/api/admin/v1/statistics/session-reporting/members/overview` | **Scoped.** Read member totals, 7-day and 24-hour activity, and 90-day trends. |
| `GET` | `/api/admin/v1/statistics/session-reporting/members/{id}` | **Scoped.** Read usage and resource-creation statistics for a member. |
| `GET` | `/api/admin/v1/statistics/conversations` | **Scoped.** Page through conversation-turn history. |
| `GET` | `/api/admin/v1/statistics/history` | **Scoped.** Page through task history. |
| `GET` | `/api/admin/v1/sessions/{id}` | Read session statistics metadata or the tombstone for a purged session. |
| `DELETE` | `/api/admin/v1/sessions/{id}` | Purge statistics for a root session and its children while retaining the tombstone and financial ledger. |
| `GET` | `/api/admin/v1/statistics/session-reporting/sessions/{id}` | Read detailed session reporting, including turns and gateway calls. |
| `GET` | `/api/admin/v1/statistics/session-reporting/resources` | **Scoped.** Read per-member resource enablement, use, invocation, and failure metrics. |
| `GET` | `/api/admin/v1/statistics/session-reporting/clients` | Read client metrics grouped by platform, version, and outcome. |
| `GET` | `/api/admin/v1/statistics/session-reporting/clients/overview` | Read distributions of sessions by client type, platform, and version. |

### Feedback and registered devices

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/v1/feedback` | **Scoped.** Page through user feedback. |
| `GET` | `/api/admin/v1/feedback/{id}` | **Scoped.** Read a feedback submission and its details. |
| `PATCH` | `/api/admin/v1/feedback/{id}` | Update the status of a feedback submission. |
| `GET` | `/api/admin/v1/feedback/{id}/attachments/{attachmentID}` | **Scoped.** Download an image attached to a feedback submission. |
| `GET` | `/api/admin/v1/endpoints` | **Scoped.** List registered client devices. |
| `GET` | `/api/admin/v1/endpoints/overview` | **Scoped.** Read totals and distributions for registered client devices. |

### Models

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/v1/models` | List models and their administrative metadata. |
| `POST` | `/api/admin/v1/models` | Create a system model configuration. |
| `POST` | `/api/admin/v1/models/discover` | Discover available text models using upstream connection settings. |
| `POST` | `/api/admin/v1/models/{modelID}/probe` | Test a saved system text or embedding model using its stored configuration. |
| `GET` | `/api/admin/v1/models/image-capabilities` | Read supported image-model qualities, aspect ratios, and operations. |
| `GET` | `/api/admin/v1/models/authorization-subjects` | List users and groups that can be granted model access. |
| `PUT` | `/api/admin/v1/models/{modelID}` | Update a system model configuration. |
| `DELETE` | `/api/admin/v1/models/{modelID}` | Delete the specified system model. |
| `PATCH` | `/api/admin/v1/models/{modelID}/enabled` | Enable or disable the specified system model. |

### Rules, skills, experts, tags, and grants

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/v1/rules` | List rules, with filters for ownership and search text. |
| `POST` | `/api/admin/v1/rules` | Create a system rule. |
| `GET` | `/api/admin/v1/rules/{id}` | Read a rule and its configuration. |
| `PUT` | `/api/admin/v1/rules/{id}` | Update a system rule at the specified revision. |
| `DELETE` | `/api/admin/v1/rules/{id}` | Delete a rule at the specified revision, subject to reference checks. |
| `PATCH` | `/api/admin/v1/rules/{id}/enabled` | Enable or disable a system rule, including an imported rule. |
| `GET` | `/api/admin/v1/skills` | List skills, with filters for ownership and search text. |
| `POST` | `/api/admin/v1/skills` | Create a skill from a multipart ZIP package, with optional metadata. |
| `GET` | `/api/admin/v1/skills/{id}` | Read a skill and its metadata. |
| `PUT` | `/api/admin/v1/skills/{id}` | Update a skill's metadata or content. |
| `DELETE` | `/api/admin/v1/skills/{id}` | Delete the specified skill. |
| `PATCH` | `/api/admin/v1/skills/{id}/enabled` | Enable or disable a skill. |
| `PUT` | `/api/admin/v1/skills/{id}/package` | Replace a skill's uploaded package. |
| `GET` | `/api/admin/v1/skills/{id}/package` | Download a skill package after checking current access. |
| `GET` | `/api/admin/v1/skills/{id}/manifest` | Read a skill's manifest text. |
| `GET` | `/api/admin/v1/experts` | List experts, with filters for ownership and search text. |
| `POST` | `/api/admin/v1/experts` | Create a system expert. |
| `GET` | `/api/admin/v1/experts/{id}` | Read an expert's configuration and dependencies. |
| `PUT` | `/api/admin/v1/experts/{id}` | Update a system expert's configuration. |
| `DELETE` | `/api/admin/v1/experts/{id}` | Delete the specified expert. |
| `GET` | `/api/admin/v1/experts/{id}/avatar` | Read an expert's avatar image. |
| `PATCH` | `/api/admin/v1/experts/{id}/enabled` | Enable or disable a system expert. |
| `POST` | `/api/admin/v1/experts/{id}/copy` | Copy a system expert as a disabled expert with no grants. |
| `POST` | `/api/admin/v1/experts/{id}/preview` | Preview an expert's resolved resources for a specified user. |
| `GET` | `/api/admin/v1/resources/authorization-subjects` | List actual users and groups that can receive resource grants. |
| `GET` | `/api/admin/v1/resources/{type}/{id}/grants` | Read the current grants for a resource. |
| `PUT` | `/api/admin/v1/resources/{type}/{id}/grants` | Replace a resource's grants at the current revision. |
| `GET` | `/api/admin/v1/tags` | List resource tags. |
| `POST` | `/api/admin/v1/tags` | Create a resource tag. |
| `PUT` | `/api/admin/v1/tags/{id}` | Rename a resource tag. |
| `DELETE` | `/api/admin/v1/tags/{id}` | Delete a resource tag. |

### MCP connectors and credentials

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/v1/connectors` | List connectors and their administrative metadata. |
| `POST` | `/api/admin/v1/connectors` | Create a connector configuration. |
| `GET` | `/api/admin/v1/connectors/{id}` | Read a connector configuration and its status. |
| `PUT` | `/api/admin/v1/connectors/{id}` | Update a connector configuration. |
| `DELETE` | `/api/admin/v1/connectors/{id}` | Delete the specified connector. |
| `PATCH` | `/api/admin/v1/connectors/{id}/enabled` | Enable or disable a connector. |
| `PATCH` | `/api/admin/v1/connectors/{id}/tools/{toolID}` | Configure a tool's enabled state or credits per call within the applicable credential context. |
| `POST` | `/api/admin/v1/connectors/{id}/test` | Test a connector with a live MCP handshake and tool discovery. |
| `GET` | `/api/admin/v1/connectors/{id}/tools` | Discover the connector's tools live in the applicable authentication context. |
| `POST` | `/api/admin/v1/connectors/{id}/oauth/authorizations` | Start an OAuth authorization to add a named credential for a centrally authenticated connector. |
| `GET` | `/api/admin/v1/connector-authorizations/{id}` | Read the status of a connector authorization transaction you initiated. |
| `GET` | `/api/admin/v1/connectors/{id}/credentials` | List centralized credential metadata without secrets. |
| `GET` | `/api/admin/v1/connectors/{id}/credentials/{credential_id}` | Read the specified credential's metadata and ETag without exposing its secret. |
| `POST` | `/api/admin/v1/connectors/{id}/credentials/{credential_id}/oauth/authorizations` | Start OAuth reauthorization for an existing credential, retaining its ID on success. |
| `POST` | `/api/admin/v1/connectors/{id}/credentials/{credential_id}/test` | Test the specified credential with a live MCP handshake and tool discovery. |
| `GET` | `/api/admin/v1/connectors/{id}/credentials/{credential_id}/tools` | Discover tools live using the specified credential context. |
| `PUT` | `/api/admin/v1/connectors/{id}/icon` | Upload a connector icon. |
| `GET` | `/api/admin/v1/connectors/{id}/icon` | Read a connector icon. |
| `GET` | `/api/admin/v1/connectors/{id}/tool-contexts` | List credential contexts available for reading a system connector's tools. |
| `GET` | `/oauth/connectors/{id}/callback` | Handle the upstream OAuth callback for a specific connector. |

### Resource package imports

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/admin/v1/resource-import-uploads` | Create a resumable resource package upload session. |
| `GET` | `/api/admin/v1/resource-import-uploads` | List the current administrator's unfinished upload sessions. |
| `GET` | `/api/admin/v1/resource-import-uploads/{id}` | Read upload progress and the list of stored chunks. |
| `DELETE` | `/api/admin/v1/resource-import-uploads/{id}` | Abandon an unfinished upload session. |
| `PUT` | `/api/admin/v1/resource-import-uploads/{id}/chunks/{index}` | Upload a numbered chunk of the resource package. |
| `POST` | `/api/admin/v1/resource-import-uploads/{id}/complete` | Validate the assembled ZIP and finalize the upload. |
| `POST` | `/api/admin/v1/resource-imports/preview` | Inspect a resource package and preview its changes. |
| `POST` | `/api/admin/v1/resource-imports` | Confirm import of the selected sections of a previewed package. |
| `GET` | `/api/admin/v1/resource-imports` | Page through resource package import batches. |
| `GET` | `/api/admin/v1/resource-imports/{id}` | Read the details of a resource package import batch. |

### Knowledge bases, documents, and imports

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/v1/kb-concurrency` | Read knowledge-base concurrency settings. |
| `PUT` | `/api/admin/v1/kb-concurrency` | Save knowledge-base concurrency settings. |
| `GET` | `/api/admin/v1/kb-models` | Read the dedicated knowledge-base model assignments. |
| `PUT` | `/api/admin/v1/kb-models/{kind}` | Save the model assignment for the specified knowledge-base model kind. |
| `GET` | `/api/admin/v1/kb` | List knowledge bases with cursor pagination. |
| `POST` | `/api/admin/v1/kb` | Create a knowledge base. |
| `POST` | `/api/admin/v1/kb/{id}/images/upload` | Upload an image for knowledge-base document content. |
| `GET` | `/api/admin/v1/kb/{id}/avatar` | Read a knowledge base's icon after checking access. |
| `GET` | `/api/admin/v1/kb/{id}` | Read knowledge-base details. |
| `PUT` | `/api/admin/v1/kb/{id}` | Update a knowledge base, optionally replacing its icon. |
| `DELETE` | `/api/admin/v1/kb/{id}` | Delete the specified knowledge base. |
| `PATCH` | `/api/admin/v1/kb/{id}/enabled` | Enable or disable a knowledge base. |
| `POST` | `/api/admin/v1/kb/search` | Search knowledge-base document chunks. |
| `POST` | `/api/admin/v1/kb/{id}/embedding-model/switch` | Switch or unbind a knowledge base's embedding model. |
| `POST` | `/api/admin/v1/kb/{id}/index/rebuild` | Rebuild a knowledge base's index. |
| `POST` | `/api/admin/v1/kb/{id}/imports/upload` | Upload a file and start or complete document import, depending on file type. |
| `GET` | `/api/admin/v1/kb/{id}/imports/models` | List models available to the caller for describing images in imports. |
| `POST` | `/api/admin/v1/kb/{id}/imports/query` | Poll AnyDoc conversion and save the document when its result is ready. |
| `POST` | `/api/admin/v1/kb/{id}/imports/result` | Check whether a document associated with an import context already exists. |
| `GET` | `/api/admin/v1/kb/{id}/documents/{documentId}/file/detail` | Download or preview the original file for an imported document. |
| `GET` | `/api/admin/v1/kb/{id}/documents` | List documents in a knowledge base. |
| `POST` | `/api/admin/v1/kb/{id}/documents` | Add a document and submit it for learning. |
| `POST` | `/api/admin/v1/kb/{id}/documents/delete` | Delete one or more document or folder IDs. |
| `POST` | `/api/admin/v1/kb/{id}/documents/move` | Move one or more nodes in a knowledge base's document tree. |
| `GET` | `/api/admin/v1/kb/{id}/documents/{documentId}` | Read an individual document. |
| `PUT` | `/api/admin/v1/kb/{id}/documents/{documentId}` | Update a document and submit it for relearning. |
| `POST` | `/api/admin/v1/kb/{id}/documents/restudy` | Submit multiple documents for relearning. |
| `GET` | `/api/admin/v1/kb/{id}/documents/{documentId}/chunks` | List the chunks of an individual document. |
| `GET` | `/api/kb/{id}/assets/{name}` | Read an image referenced by knowledge-base content after checking access. |
| `POST` | `/internal/kb/imports/images/upload` | Receive an AnyDoc image upload through the server-issued signed callback. |

### Cloud environments and images

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/v1/environments` | **Scoped.** List cloud environments with filters and paging, subject to the installed module's route rules. |
| `GET` | `/api/admin/v1/environments/{id}` | Read the details of a cloud environment. |
| `DELETE` | `/api/admin/v1/environments/{id}` | Delete a running instance while retaining its persistent directory. |
| `GET` | `/api/admin/v1/environments/{id}/runtime` | Read the environment's runtime version and upgrade capability. |
| `POST` | `/api/admin/v1/environments/{id}/runtime/upgrade` | Upgrade the environment's runtime without rebuilding its container. |
| `GET` | `/api/admin/v1/environments/{id}/operations` | List operations for the specified environment. |
| `POST` | `/api/admin/v1/environments/{id}/stop` | Request that a cloud environment stop. |
| `GET` | `/api/admin/v1/system-images` | List system images that have not been removed from the catalog. |
| `POST` | `/api/admin/v1/system-images/pull` | Pull a system image from an online registry. |
| `POST` | `/api/admin/v1/system-images/upload` | Upload a Docker image archive. |
| `GET` | `/api/admin/v1/system-images/{id}` | Read a system image and its processing progress. |
| `PATCH` | `/api/admin/v1/system-images/{id}` | Change a system image's display name. |
| `DELETE` | `/api/admin/v1/system-images/{id}` | Remove a system image from the catalog without affecting existing instances. |
| `GET` | `/api/admin/v1/environment-images` | List cloud environment images synced to the server. |
| `POST` | `/api/admin/v1/environment-images/sync` | Sync a digest-pinned image into the server registry. |
| `GET` | `/api/admin/v1/environment-specifications` | Read the global cloud-desktop specification catalog. |
| `PUT` | `/api/admin/v1/environment-specifications` | Atomically replace the global cloud-desktop specification catalog. |

### Environment capacity and engine hosts

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/v1/environment-hosts` | List host capacity for scheduling cloud environments. |
| `GET` | `/api/admin/v1/environment-hosts/{id}/setup` | Read the authorization scope for an environment host. |
| `PUT` | `/api/admin/v1/environment-hosts/{id}/setup` | Atomically update the authorization scope for an environment host. |
| `PATCH` | `/api/admin/v1/environment-hosts/{id}/scheduling` | Set whether an environment host accepts new allocations. |
| `PUT` | `/api/admin/v1/environment-hosts/{id}` | Set the host scheduling switch through the legacy endpoint. |
| `POST` | `/api/admin/v1/engine-host-enrollments` | Generate an enrollment command for installing an engine host. |
| `GET` | `/api/admin/v1/engine-upgrade` | Read the shared engine installation or upgrade command. |
| `GET` | `/api/admin/v1/engine-hosts` | Page through engine hosts and their latest preflight reports. |
| `POST` | `/api/admin/v1/engine-hosts/{id}/upgrade` | Dispatch an engine upgrade job to the specified host. |
| `POST` | `/api/admin/v1/engine-hosts/{id}/enrollment` | Regenerate the installation command for a host awaiting enrollment. |
| `DELETE` | `/api/admin/v1/engine-hosts/{id}` | Revoke the specified engine host's enrollment. |
| `DELETE` | `/api/admin/v1/engine-hosts/{id}/record` | Remove a host from the management list and revoke its access without uninstalling it. |

## Contract and implementation notes

These differences were found by reading the pinned sources, not by calling a deployment. They do not change the operation index, which follows [Admin OpenAPI](./admin.yaml).

- The [Chinese overview's session-analysis note](./README.md#会话分析概览) says the overview is admin-only. The [OpenAPI operation](./admin.yaml#L1722) and the [registration](../internal/stats/service.go#L60) instead put it on the scoped read path. The guide follows the contract and implementation here.
- The [Chinese audit note](./README.md#操作审计) says only admins can read audits. The [audit operation](./admin.yaml#L1566) describes supervisor scope and redaction, and the [audit registration](../internal/audit/service.go#L87) uses a scoped read wired through the shared console router. The guide follows the scoped behavior.
- The [OpenAPI download description](./admin.yaml#L101) mentions browser sessions, with no operation-level override of the global security alternatives. The [route registration](../internal/app/app.go#L309) uses the shared Admin middleware, which [also processes an explicit automation token](../internal/identity/middleware.go#L58). Browser-session access is the documented usage; confirm whether automation access should be stated explicitly in the contract.
- The [rule detail and update operations](./admin.yaml#L3785) refer callers to the last ETag for writes, but do not declare the success response header. The [resource handlers](../internal/resource/store.go#L887) set the ETag on read and save. The update example shows that implemented header.
- The [create-user operation](./admin.yaml#L2868) documents `409 user_exists`. The [handler](../internal/identity/admin.go#L237) can also return `409 seats_exceeded` or `503 seats_unavailable`/`member_writer_unavailable` when the applicable deployment enforces seat limits or the member writer is unavailable. Confirm whether to extend the OpenAPI responses; this guide does not treat those as universal deployment behavior.
- The [identity router](../internal/identity/admin.go#L40) also registers `GET /api/admin/v1/me` and `PATCH /api/admin/v1/users/{userID}`, neither of which is declared in this OpenAPI file. Confirm whether to document them in the contract; they are not part of the 218-operation index.
