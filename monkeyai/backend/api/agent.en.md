# MonkeyAI Agent API reference

## Authentication and callers

This reference is for MonkeyAI client and integration developers. Use the public origin of your MonkeyAI deployment as the base URL. The [Agent OpenAPI contract](./agent.yaml) (version 1.0.0) on this branch contains the complete request and response schemas, constraints, and per-operation status codes. Administrator APIs and standalone host enrollment have separate contracts: [Admin](./admin.yaml) and [Host](./host.yaml).

| Caller | Credential and boundary |
| --- | --- |
| Signed-in desktop, mobile, or web client | Send `Authorization: Bearer <access_token>` for the Agent REST APIs. The token identifies the user; it does not grant access to another user's resources. Visibility, ownership, sharing, and review policy still apply. |
| OAuth installation client | Discover deployment capabilities at `/.well-known/oauth-authorization-server`. Use the registered client ID and redirect URI, browser consent, and PKCE S256 for authorization-code login. Exchange the code with the original redirect URI and verifier at `/oauth/token` using form encoding. Refresh with the rotated refresh token; replay of an already rotated token revokes the grant family. |
| Browser consent UI | Completion and device decisions use the `monkeyai_session` cookie and the consent request's CSRF checks, not an Agent Bearer token. Public lookup endpoints may show the current browser login state without requiring login. |
| Independently authorized runtime | Use the device authorization flow for `monkeyai-runtime`. A machine-bound runtime grant is not a desktop control grant: it can use authorized account resources, but not interactive-only routes such as billing or feedback. Runtime invocation-key management requires a bound machine and key. |
| Remote control client | Request a short-lived target-specific ticket using OAuth and the required device/business scopes. Device proxy routes use that ticket, not the OAuth access token. The general WebSocket bridge to a target uses `monkeyai.v1` plus `monkeyai.token.<ticket>`; the terminal uses `monkeyai.terminal.v1` with the ticket subprotocol or Bearer ticket. |
| MCP or image gateway client | Create a separate invocation key with the signed-in OAuth token. Send the key as Bearer for MCP (`mcp:invoke`). For image calls (`model:invoke`), `X-Api-Key` takes precedence over Bearer. Neither gateway accepts the OAuth access token as an invocation key. |
| Scoped file or media client | Isolated runtime preview/file URLs carry a signed grant tied to the configured origin and target. Local design media uses a short-lived media JWT (Bearer or `token` query parameter); a supplied Authorization header takes precedence without query fallback. Request `target=monkeyai-media` from the design token endpoint; its JWT cannot be replaced with an Agent or design hub token. A knowledge-base MCP upload can use a temporary, target-bound upload token. Do not log these URLs or credentials. |

Request the scopes appropriate to the operation. For example, environment reads use `environment:read`, environment changes use `environment:manage`, device connections use `device:connect`, and desktop pairing control uses `device:manage`. Old tokens do not acquire new scopes on refresh. The OAuth device flow and the desktop-to-mobile pairing flow are separate. In pairing, the desktop creates and approves the request; the phone joins with the QR secret, binds a PKCE challenge, and exchanges the resulting device code using the pairing-code grant. Follow the returned polling interval; `slow_down` tells the phone to add five seconds. The mobile token does not carry device management or publishing permission.

- [Read resources and paginate](#read-resources-and-paginate)
- [Search or update a knowledge base](#search-or-update-a-knowledge-base)
- [Select and use a connector credential](#select-and-use-a-connector-credential)
- [Handle errors](#handle-errors)
- [Operation index](#operation-index) · [Contract and implementation differences](#contract-and-implementation-differences)

### Exchange an authorization code

After desktop browser consent, exchange the returned code. Use the same registered redirect URI and the original PKCE verifier from the authorization request. The origin and credentials below are placeholders.

```sh
BASE_URL='https://<your-monkeyai-host>'

curl --include "$BASE_URL/oauth/token" \
  -H 'Accept-Language: en-US' \
  --data-urlencode 'grant_type=authorization_code' \
  --data-urlencode 'client_id=monkeyai-desktop' \
  --data-urlencode 'redirect_uri=monkeyai-desktop://oauth/callback' \
  --data-urlencode 'code=<authorization-code>' \
  --data-urlencode 'code_verifier=<original-pkce-verifier>'
```

A `200` JSON response includes `access_token`, `refresh_token`, `token_type`, and `expires_in`; it is marked `Cache-Control: no-store`. Send the access token to the Agent API and keep the refresh token out of resource requests and logs. OAuth `400 invalid_grant` calls for checking the code, callback, or verifier, not replaying the same exchange.

### Request and response conventions

Use `Content-Type: application/json` for JSON bodies. Use URL-encoded forms for OAuth token and device flows, and multipart bodies for uploads that declare them. Ordinary REST success bodies are endpoint-specific JSON, not a universal `data` wrapper. Design catalog JSON is an exception: catalog successes use `{code: 0, message: "", data: ...}`; the design token response is a bare object. Follow redirects only where documented; inspect the status and media type before decoding ZIPs, images, HTML, forwarded responses, or protocol frames. A `204` or `304` response has no body.

Treat `202` according to the operation. For a reviewable personal resource, it is an approval receipt, not effective content or permission: retain `resource_id` and `approval_id`, check the approval, and re-read the resource. A share may also still be waiting for the first publication. For document ingestion or a cloud operation, `202` instead means work was accepted for processing; for an MCP notification it is an empty acknowledgment.

## Read resources and paginate

Read settings, models, rules, skills, experts, connectors, and knowledge bases separately; `GET /api/v1/config` is no longer supported. The example uses shell variables throughout this guide. Replace the placeholder deployment origin and retrieve a real token through the OAuth flow; never hard-code or commit one.

```sh
ACCESS_TOKEN='<oauth-access-token>'

curl --include --get "$BASE_URL/api/v1/models" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Accept-Language: en-US' \
  --data-urlencode 'owner=shared' \
  --data-urlencode 'page=1' \
  --data-urlencode 'page_size=20'
```

A `200` contains `models`, `model_gateway`, `version`, `total_count`, `page`, and `page_size`. Use a model's `model` selector (not its display name) for gateway calls. Model API keys and upstream configuration are not exposed to recipients. The conditional catalog reads send `ETag` and `Cache-Control: private, no-cache`. Save the returned ETag with its quoted value, then send it as `If-None-Match` on the **same** request. A `304` reuses that cached page; a `200` replaces it, including removed or revoked entries. Cache per deployment, authenticated user, endpoint, and query. The `version` is specific to the returned representation, not a shared revision across catalogs. Do not use a catalog ETag as the edit revision: get the resource detail and send its revision ETag as `If-Match` where required.

| Listing family | Input and result |
| --- | --- |
| Models, rules, skills, experts, connectors, knowledge bases | `page` starts at 1 (default 1, max 1,000,000); `page_size` defaults to 20 and is at most 100. An invalid value returns `400`. Filters apply before pagination; `total_count` is the filtered count. Use `owner=all/team/mine/shared` where advertised, `q` for search, and `tag_id` or repeated/comma-separated `tag_ids` where supported (any matching tag). The array key is resource-specific, for example `rules` or `knowledge_bases`, not always `items`. |
| Knowledge-base documents | `items`, `total_count`, `page`, and `page_size`. Use `q`, `status`, and `source_type` before paging. List rows omit document body content; fetch the document detail to read it. |
| Author inventory, approvals, and approval-backed drafts | `items` and `total`. `resources/mine` requires `resource_type`; approvals accept `status`, `resource_type`, and `action`. Do not use this inventory as a runtime catalog. |
| Endpoints and credit entries | `items`, `total`, `page`, and `page_size`; the remote endpoint directory adds `version`. The session index instead nests page information under `pagination`. |
| Cloud environments and operations | `items`, `page`, and `page_size`, without a total. System images and environment specifications are catalogs, not pages. Do not require a count field across all lists. |

An author's catalog can include a first unpublished draft, or mark an existing row with a pending edit while still serving its published content. Gate runtime use on effective content and current permissions. The expert manifest and resource resolution expose `available` and `issues`; a read can succeed even if the selection is not runnable. Required rules are included during resolution; optional rules can be selected in `rule_ids`. Select the model independently of the expert.

## Search or update a knowledge base

1. List accessible libraries with `GET /api/v1/kb`. Read the chosen library with `GET /api/v1/kb/{id}`. Use `permissions.can_write_content` to decide whether to offer writing. Read/write access includes content deletion, not library settings, re-sharing, permission management, or deletion of the library. An owner can manage personal library grants via the permissions endpoints.
2. Search learned content with `POST /api/v1/kb/search`. `query` is required, `kb_ids` can narrow the search to at most 50 accessible libraries, and `top_k` defaults to 8 (range 1–20). Omit `kb_ids` to search across accessible libraries; pass IDs explicitly if the deployment has more than 50. A library with no learned content contributes no hits. `filters` is reserved, not an implemented generic filter.

```sh
curl --include "$BASE_URL/api/v1/kb/search" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Accept-Language: en-US' \
  -H 'Content-Type: application/json' \
  --data '{"query":"expense approval policy","kb_ids":["11111111-1111-4111-8111-111111111111"],"top_k":5}'
```

Replace the illustrative UUID with a library the caller can read. A `200` reports `items`, `retrieval_mode`, `channels_used`, `fusion`, `degraded`, and `warnings` along with the query. Hits identify the library, document, and chunk; use the returned citation information where available. Search uses lexical retrieval without a usable embedding model, and hybrid retrieval when configured. A failed vector channel can fall back to lexical; read the reported channels and warnings, not an assumed mode. Bad input returns `400`; an inaccessible explicitly selected ID can return `404` in this implementation.

3. To write a text document, send JSON such as `{ "title": "Expense policy", "content": "..." }` to `POST /api/v1/kb/{id}/documents`. A text document is returned as `202` with `status=pending` while learning runs. Use the document list/detail to check its state. For binary sources use the import workflow, not the text body. Library create/update also support multipart `metadata` (a JSON string) and one `avatar` image when setting an icon.
4. For collaborative edits use the document's `expected_revision` or REST `If-Match` as specified. For batch move/delete, pass `ids` and a per-ID `expected_revisions` map as required. Inspect `succeeded` and `failed` even on a successful HTTP response; the batch item `reason` is not the top-level error envelope. `403` means a read-only member cannot write; missing and stale required revisions can produce `428` and `412`. Read the current state before retrying a conflict.
5. For an original, use `GET /api/v1/kb/{id}/documents/{documentId}/file/detail`; the default is an attachment, and `preview=true` permits inline PDF only. URLs served by `/api/kb/{id}/assets/{name}` use an OAuth access token or browser session, never an MCP key. The dedicated MCP upload returns a separate target-bound token and upload URL via `kb_upload_file`; send original bytes outside model context and use the returned task context to poll a pending import.

## Select and use a connector credential

1. Start with `GET /api/v1/connectors` using OAuth. Treat it as connector and credential metadata, not a live tool directory. A caller must still have permission to use the connector, and independent credentials belong to that caller. The connector's `authorization_mode` determines the next step:

   | Mode | Inspect and test with OAuth | Invoke with the MCP key |
   | --- | --- | --- |
   | `none` | Call connector-level `/tools` or `/test`. | Use the connector's gateway URL without a credential ID. |
   | `centralized` | Call connector-level `/tools`. Only administrators can test centrally. | Use the published gateway URL for the centralized credential. |
   | `independent` | List `/credentials`, pick a credential, then use its `/tools` or `/test` path. | Use that credential's gateway URL. Sharing the connector does not share the owner's secrets. |

2. Add a named Header credential with `POST /api/v1/connectors/{id}/credentials` and JSON containing `name` and `http_headers`. A `201` returns metadata and an ETag, not Header values. The server attempts a test after saving; a failed test does not undo the save. Alternatively, start OAuth authorization with `name`, open the returned authorization URL, and poll `GET /api/v1/connector-authorizations/{id}` using the initiator's token. `succeeded` includes `credential_id`; inspect the connection status separately. Use the credential ETag when replacing Headers, revoking, or reauthorizing that credential. The OAuth callback is a browser page, not a client JSON endpoint.
3. For a session, call `POST /api/v1/resources/resolve` with `expert_id` and/or explicit resource IDs. To select an independent credential, include its connector in `connector_ids` (or via the expert) and set `connector_bindings` to a map of connector ID to credential ID. A single authorized credential can be selected automatically; zero or several become issues in a `200` result, potentially setting `available=false`. An invalid explicit binding does not silently choose a different credential. Use explicit tool reads for live discovery; resolution uses the usable stored snapshot. Do not interpret an empty snapshot as proof that the upstream has no tools.
4. Use the gateway address returned for the selected connector/credential, and a separate `mcp:invoke` key. Creating it is a standard REST request:

```sh
curl --include "$BASE_URL/api/v1/api-keys" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Accept-Language: en-US' \
  -H 'Content-Type: application/json' \
  --data '{"name":"Example connector client","scopes":["mcp:invoke"],"expires_in_days":90}'
```

A `201` includes `api_key` once; store it securely and use `GET /api/v1/api-keys` for metadata only. For invocation, configure a Streamable HTTP MCP client with the returned `mcp_gateway.url` and `Authorization: Bearer <invocation-api-key>`. Initialize, send `notifications/initialized` without an ID, then use `tools/list` and the names it returns. Send the negotiated `MCP-Protocol-Version` on subsequent requests. The gateway returns JSON-RPC over HTTP, gives empty `202` for notifications, and does not provide downstream SSE subscriptions or sessions. Missing credential context on a credentialed connector can return `400 credential_selection_required`. If a tool call's result is unknown, do not automatically replay it; follow the gateway's idempotency and billing rules in the contract.

## Handle errors

Inspect HTTP status and content type first, then branch on the stable error code. For ordinary Agent REST errors, read `error.code` and show `error.message`. Some responses include `error.references` for recovery; they do not add a top-level or nested `reason` to this envelope. As an example, omitting the Bearer token on the model catalog can return:

```http
HTTP/1.1 401 Unauthorized
Content-Type: application/json; charset=utf-8
Content-Language: en-US
Vary: Accept-Language

{"error":{"code":"invalid_token","message":"A Bearer access token is required. [trace_id: 0123456789abcdef0123456789abcdef]"}}
```

Send `Accept-Language: en-US` for English. Supported language variants are matched to `en-US` or `zh-CN`; absent or unsupported values fall back to `zh-CN`. Read `Content-Language` and honor `Vary: Accept-Language`. The trace ID above is illustrative; keep the actual `X-Request-ID` and any `trace_id` suffix for support, without retaining credentials or private content. The trace and request IDs are distinct. Do not match localized messages or assume upstream text, persisted `last_error`, or user content is translated.

| HTTP result | What to do |
| --- | --- |
| `400` / `422` | Fix the request using the endpoint's validation rules when it defines the status. Do not retry an unchanged invalid payload. |
| `401` / `403` | Check credential type, expiry, and then scopes or resource permissions. A valid token alone is not sufficient. |
| `404` | Check the identifier and current access. Many resource reads deliberately use the same status for missing and inaccessible content. Router-level `404` or `405` can be plain text. |
| `409` / `412` / `428` | Resolve the conflict, reload the current revision, or supply the required precondition as indicated by the code and endpoint. |
| `429` / `5xx` | Honor `Retry-After` when sent. Back off for temporary failures; do not blindly repeat non-idempotent operations. |

Exceptions matter: OAuth token errors use `error` and `error_description`. An OAuth `503 server_error` is not `invalid_grant`; back off rather than clearing the existing login. MCP uses numeric JSON-RPC errors and may put a business code in `error.data.code`; distinguish that from tool-result failures such as `isError`. Frozen design catalog errors have their own envelope, HEAD responses have no body, and relay routes can preserve upstream responses. Follow the route's contract rather than decoding every failure as ordinary Agent JSON.

## Operation index

All 179 HTTP operations declared in [agent.yaml](./agent.yaml), grouped by task. Paths are relative to the deployment origin. **OAuth** means the default Agent OAuth Bearer access token. Named OAuth scopes in the credential column are additional requirements, not separate credentials. Statuses shown are successful or conditional outcomes unless explicitly marked as unsupported. For schemas, limits, and all errors, search the [OpenAPI contract](./agent.yaml) for the exact path and method.

For request bodies, use JSON unless the route specifies another encoding; the index calls out common non-JSON bodies. An empty response or HEAD has no body. Range responses may include a multipart range body where the contract permits multiple ranges.

- [OAuth, pairing, and public login](#oauth-pairing-and-public-login) · [Author inventory, approvals, and sharing](#author-inventory-approvals-and-sharing)
- [Settings and models](#settings-and-models) · [Rules, skills, experts, and resource resolution](#rules-skills-experts-and-resource-resolution)
- [Connector catalog, credentials, and MCP gateway](#connector-catalog-credentials-and-mcp-gateway) · [Knowledge bases, documents, and imports](#knowledge-bases-documents-and-imports)
- [Invocation keys, image tasks, billing, and feedback](#invocation-keys-image-tasks-billing-and-feedback) · [Cloud environments](#cloud-environments)
- [Sessions, devices, remote relay, and files](#sessions-devices-remote-relay-and-files) · [Design resources](#design-resources)

### OAuth, pairing, and public login

| Method and path | Purpose | Credential | Response |
| --- | --- | --- | --- |
| `GET /api/auth/v1/capabilities` | Read the feature flags currently advertised by this deployment. | Public | 200 JSON |
| `GET /.well-known/oauth-authorization-server` | Discover OAuth endpoints, supported grants, and scopes. | Public | 200 JSON |
| `GET /oauth/authorize` | Start browser authorization for an installed client using PKCE. | Browser flow + PKCE | 302 redirect |
| `POST /oauth/token` | Exchange an authorization, pairing, or device code, or refresh an installation grant. Request: form. | OAuth grant credentials | 200 OAuth token JSON |
| `POST /oauth/pairing` | Create a short-lived QR pairing request from the desktop. | device:manage | 200 JSON |
| `POST /oauth/pairing/{pairingID}/join` | Join the QR pairing on the phone and bind its PKCE challenge. | Pairing secret + PKCE | 200 JSON |
| `GET /oauth/pairing/{pairingID}` | Read pairing state and phone information as the initiating user. | OAuth; initiating interactive user | 200 JSON |
| `POST /oauth/pairing/{pairingID}/approve` | Approve the phone pairing with the user-entered short code. | device:manage | 200 JSON |
| `POST /oauth/revoke` | Revoke the current installation grant family. Request: form. | OAuth revocation credentials | 200 empty |
| `GET /api/auth/v1/client-requests/{requestID}` | Read a frozen installation consent request and browser sign-in state. | Public lookup; optional session | 200 JSON |
| `POST /api/auth/v1/client-requests/{requestID}/complete` | Complete installation consent and generate the one-time callback. | Browser session + CSRF | 200 JSON |
| `POST /oauth/device/authorization` | Request independent runtime authorization for a machine and public key. Request: form. | Runtime device request | 200 JSON |
| `POST /api/auth/v1/device/decision` | Approve or deny a runtime device request in the browser. | Browser session + CSRF | 200 empty |
| `GET /api/auth/v1/client-requests/device` | Look up a frozen runtime request using its user-facing code. | Short-code lookup | 200 empty |
| `GET /api/auth/v1/methods` | Read which sign-in methods are available without signing in. | Public | 200 JSON |
| `GET /api/auth/v1/branding` | Read public deployment branding. | Public | 200 JSON |
| `GET /api/auth/v1/branding/logo` | Download the public branding logo, if configured. | Public | 200 PNG; 304 |
| `POST /api/auth/v1/email/code` | Request an email verification code. | Public | 200 JSON |
| `POST /api/auth/v1/email/reset-password` | Reset a password with an email verification code. | Public | 200 JSON |
| `POST /api/auth/v1/login` | Sign in to the client with a password. | Public | 200 JSON |
| `POST /api/auth/v1/email/login` | Sign in to the client with an email verification code. | Public | 200 JSON |

### Author inventory, approvals, and sharing

| Method and path | Purpose | Credential | Response |
| --- | --- | --- | --- |
| `GET /api/v1/resources/mine` | List the caller's published resources and drafts for author management. | OAuth | 200 JSON |
| `GET /api/v1/approvals` | List the caller's approval requests with optional state and resource filters. | OAuth | 200 JSON |
| `GET /api/v1/approvals/{id}` | Read the caller's approval request and its outcome. | OAuth | 200 JSON |
| `GET /api/v1/resources/drafts` | List the approval records associated with unpublished drafts. | OAuth | 200 JSON |
| `GET /api/v1/groups` | List groups or search for groups to share with. | OAuth | 200 JSON |
| `GET /api/v1/users` | Search for eligible sharing recipients by name or email. | OAuth | 200 JSON |
| `GET /api/v1/resources/shares` | Read effective grants and pending or rejected share requests for an owned resource. | OAuth | 200 JSON |
| `POST /api/v1/resources/shares` | Share selected owned resources with users or groups, subject to review policy. | OAuth | 200 JSON; 202 JSON; 204 empty |
| `DELETE /api/v1/resources/shares` | Revoke the specified direct grants and pending share targets in a batch. | OAuth | 204 empty |
| `GET /api/v1/settings/member_resource_policy` | Read the effective personal-resource policies for the signed-in account. | OAuth | 200 JSON |

### Settings and models

| Method and path | Purpose | Credential | Response |
| --- | --- | --- | --- |
| `GET /api/v1/settings` | Read the agent settings without server secrets. | OAuth | 200 JSON; 304 empty |
| `GET /api/v1/models/tags` | List tags on model configurations available to the caller. | OAuth | 200 JSON |
| `GET /api/v1/models` | Read available model selectors and model gateway information. | OAuth | 200 JSON; 304 empty |
| `POST /api/v1/models` | Create a personal model configuration or submit it for review. | OAuth | 201 JSON; 202 JSON |
| `GET /api/v1/models/{modelID}` | Read an owned model for editing without disclosing its stored key. | OAuth | 200 JSON |
| `PUT /api/v1/models/{modelID}` | Update the caller's model configuration. | OAuth | 200 JSON; 202 JSON |
| `DELETE /api/v1/models/{modelID}` | Delete the caller's model and associated shares. | OAuth | 204 empty |

### Rules, skills, experts, and resource resolution

| Method and path | Purpose | Credential | Response |
| --- | --- | --- | --- |
| `GET /api/v1/rules` | Read the rule catalog, including which rules are required. | OAuth | 200 JSON; 304 empty |
| `POST /api/v1/rules` | Create a personal rule or submit it for review. | OAuth | 201 JSON; 202 JSON |
| `GET /api/v1/rules/{id}` | Read an owned personal rule for editing. | OAuth | 200 JSON |
| `PUT /api/v1/rules/{id}` | Edit an owned personal rule. | OAuth | 200 JSON; 202 JSON |
| `DELETE /api/v1/rules/{id}` | Delete an owned personal rule. | OAuth | 204 empty |
| `GET /api/v1/skills/tags` | List tags on skill configurations available to the caller. | OAuth | 200 JSON |
| `GET /api/v1/skills` | Read the effective skill catalog with caller-visible review state. | OAuth | 200 JSON; 304 empty |
| `POST /api/v1/skills` | Upload a skill ZIP to create a personal skill. Request: multipart. | OAuth | 201 JSON; 202 JSON |
| `GET /api/v1/skills/{id}/package` | Download a skill ZIP using current resource permissions. | OAuth | 200 ZIP |
| `PUT /api/v1/skills/{id}/package` | Replace the package for a personal skill the caller owns. Request: multipart. | OAuth | 200 JSON; 202 JSON |
| `GET /api/v1/skills/{id}` | Read a personal skill the caller owns. | OAuth | 200 JSON |
| `PUT /api/v1/skills/{id}` | Edit a personal skill the caller owns. | OAuth | 200 JSON; 202 JSON |
| `DELETE /api/v1/skills/{id}` | Delete a personal skill the caller owns. | OAuth | 204 empty |
| `GET /api/v1/skills/{id}/manifest` | Read the manifest content of an owned personal skill. | OAuth | 200 JSON |
| `GET /api/v1/experts/tags` | List tags on expert configurations available to the caller. | OAuth | 200 JSON |
| `GET /api/v1/experts/knowledge-support` | Check whether personal experts can bind knowledge bases. | OAuth | 200 JSON |
| `GET /api/v1/experts/avatar-support` | Check whether personal experts can write avatar images. | OAuth | 200 JSON |
| `GET /api/v1/experts` | List available experts and their manifest paths. | OAuth | 200 JSON; 304 empty |
| `POST /api/v1/experts` | Create a personal expert or submit it for review. | OAuth | 201 JSON; 202 JSON |
| `GET /api/v1/experts/{id}/manifest` | Read an available expert's prompt and resolved dependency manifest. | OAuth | 200 JSON; 304 empty |
| `GET /api/v1/experts/{id}/skills/{skillID}/package` | Download a linked skill ZIP using the expert's delegated access rules. | OAuth | 200 ZIP |
| `GET /api/v1/experts/{id}/avatar` | Read the avatar of an expert the caller may access. | OAuth | 200 image |
| `GET /api/v1/experts/{id}` | Read a personal expert the caller owns for editing. | OAuth | 200 JSON |
| `PUT /api/v1/experts/{id}` | Edit a personal expert the caller owns. | OAuth | 200 JSON; 202 JSON |
| `DELETE /api/v1/experts/{id}` | Delete a personal expert the caller owns. | OAuth | 204 empty |
| `POST /api/v1/resources/resolve` | Resolve the selected expert, rules, skills, and connector bindings for use. | OAuth | 200 JSON |

### Connector catalog, credentials, and MCP gateway

| Method and path | Purpose | Credential | Response |
| --- | --- | --- | --- |
| `GET /api/v1/connectors/tags` | List tags on connector configurations available to the caller. | OAuth | 200 JSON |
| `GET /api/v1/connectors` | Read connector metadata and available credential contexts without live tool discovery. | OAuth | 200 JSON; 304 empty |
| `POST /api/v1/connectors` | Create a personal connector or submit it for review. | OAuth | 201 JSON; 202 JSON |
| `GET /api/v1/connectors/{id}/icon` | Download an icon for a connector the caller may access. | OAuth | 200 PNG |
| `PUT /api/v1/connectors/{id}/icon` | Upload an icon for an owned personal connector. Request: multipart. | OAuth | 200 JSON; 202 JSON |
| `GET /api/v1/connectors/{id}` | Read an owned personal connector for editing. | OAuth | 200 JSON |
| `PUT /api/v1/connectors/{id}` | Edit an owned personal connector. | OAuth | 200 JSON; 202 JSON |
| `DELETE /api/v1/connectors/{id}` | Delete an owned personal connector. | OAuth | 204 empty |
| `POST /api/v1/connectors/{id}/test` | Test a connector that does not require an independent credential. | OAuth | 200 JSON |
| `GET /api/v1/connectors/{id}/tools` | Discover current tools for a connector without independent credentials. | OAuth | 200 JSON |
| `POST /api/v1/connectors/{id}/oauth/authorizations` | Start OAuth authorization to add a named credential. | OAuth | 200 JSON |
| `GET /oauth/connectors/{id}/callback` | Complete or report the outcome of a connector's OAuth browser callback. | OAuth state; no Agent token | 200 HTML |
| `GET /api/v1/connector-authorizations/{id}` | Poll an OAuth authorization transaction started by the current user. | OAuth | 200 JSON |
| `GET /api/v1/connectors/{id}/credentials` | List the caller's independent credentials for a connector. | OAuth | 200 JSON |
| `POST /api/v1/connectors/{id}/credentials` | Save a named Header credential and attempt an initial connection test. | OAuth | 201 JSON |
| `GET /api/v1/connectors/{id}/credentials/{credential_id}` | Read a specific credential's metadata and revision ETag. | OAuth | 200 JSON |
| `PATCH /api/v1/connectors/{id}/credentials/{credential_id}` | Rename a credential or replace its complete Header set. | OAuth | 200 JSON |
| `DELETE /api/v1/connectors/{id}/credentials/{credential_id}` | Revoke a credential and invalidate its tool catalog. | OAuth | 204 empty |
| `POST /api/v1/connectors/{id}/credentials/{credential_id}/oauth/authorizations` | Reauthorize one OAuth credential without changing its ID. | OAuth | 200 JSON |
| `POST /api/v1/connectors/{id}/credentials/{credential_id}/test` | Test the upstream connection and discover tools for one credential. | OAuth | 200 JSON |
| `GET /api/v1/connectors/{id}/credentials/{credential_id}/tools` | Discover current tools for one credential. | OAuth | 200 JSON |
| `POST /mcp/connectors/{id}` | Invoke an MCP operation on a connector with no upstream authentication. | MCP key | 200 JSON-RPC; 202 empty |
| `GET /mcp/connectors/{id}` | Reject SSE subscription attempts on this stateless MCP route. | MCP key | 405; no subscription |
| `DELETE /mcp/connectors/{id}` | Reject downstream session-close requests on this stateless MCP route. | MCP key | 405; no session |
| `POST /mcp/connectors/{id}/credentials/{credential_id}` | Invoke an MCP operation using a specific centralized or independent credential. | MCP key | 200 JSON-RPC; 202 empty |
| `GET /mcp/connectors/{id}/credentials/{credential_id}` | Reject SSE subscription attempts on this stateless credential route. | MCP key | 405; no subscription |
| `DELETE /mcp/connectors/{id}/credentials/{credential_id}` | Reject downstream session-close requests on this stateless credential route. | MCP key | 405; no session |

### Knowledge bases, documents, and imports

| Method and path | Purpose | Credential | Response |
| --- | --- | --- | --- |
| `GET /api/v1/kb` | List accessible knowledge bases and caller-visible review state. | OAuth | 200 JSON; 304 empty |
| `POST /api/v1/kb` | Create a personal knowledge base or submit it for review. Request: JSON or multipart. | OAuth | 201 JSON; 202 JSON |
| `GET /api/v1/kb/tags` | List tags on knowledge bases available to the caller. | OAuth | 200 JSON |
| `POST /api/v1/kb/search` | Search learned chunks in accessible knowledge bases. | OAuth | 200 JSON |
| `POST /api/v1/kb/{id}/images/upload` | Upload a content image without creating or editing a document. Request: multipart. | OAuth | 201 JSON |
| `GET /api/v1/kb/{id}/avatar` | Read an accessible knowledge base's custom avatar. | OAuth | 200 image |
| `GET /api/v1/kb/{id}` | Read an accessible library and the caller's effective permissions. | OAuth | 200 JSON |
| `PUT /api/v1/kb/{id}` | Update the caller's personal library settings or avatar. Request: JSON or multipart. | OAuth | 200 JSON; 202 JSON |
| `DELETE /api/v1/kb/{id}` | Delete a personal library the caller owns. | OAuth | 204 empty |
| `GET /api/v1/kb/permissions/list` | Read the grants on a personal library the caller owns. | OAuth | 200 JSON |
| `PUT /api/v1/kb/permissions/update` | Update a personal library's grants using its revision ETag. | OAuth | 200 JSON; 202 JSON |
| `POST /api/v1/kb/documents/restudy` | Queue accessible writable documents for relearning and report per-document results. | OAuth | 202 JSON |
| `POST /api/v1/kb/{id}/imports/upload` | Upload an original file or retry a prepared import. Request: multipart or JSON. | OAuth | 200 JSON |
| `GET /api/v1/kb/{id}/imports/models` | List image-captioning models available for imports. | OAuth | 200 JSON |
| `POST /api/v1/kb/{id}/imports/query` | Poll the file conversion result for a prepared import. | OAuth | 200 JSON |
| `POST /api/v1/kb/{id}/imports/result` | Check whether a document produced by an import exists. | OAuth | 200 JSON |
| `GET /api/kb/{id}/assets/{name}` | Read a protected knowledge-base image or original file. | OAuth or browser session | 200 binary |
| `GET /api/v1/kb/{id}/documents/{documentId}/file/detail` | Download the original file for a document or request inline PDF preview. | OAuth | 200 binary |
| `GET /api/v1/kb/{id}/documents` | List readable documents, excluding their body content. | OAuth | 200 JSON |
| `POST /api/v1/kb/{id}/documents` | Create a document or folder in a writable library. | OAuth | 202 JSON |
| `POST /api/v1/kb/{id}/documents/delete` | Delete document or folder nodes and report per-ID results. | OAuth | 200 JSON |
| `POST /api/v1/kb/{id}/documents/move` | Move document or folder nodes and report per-ID results. | OAuth | 200 JSON |
| `GET /api/v1/kb/{id}/documents/{documentId}` | Read the detail of an accessible document. | OAuth | 200 JSON |
| `PUT /api/v1/kb/{id}/documents/{documentId}` | Edit a writable document and requeue it for learning when applicable. | OAuth | 202 JSON |
| `POST /mcp/kb/{id}/files/upload` | Upload original bytes to a knowledge base with a scoped upload token or MCP key. Request: multipart. | Upload token or MCP key | 201 JSON |
| `POST /mcp/kb` | Use the built-in knowledge-base tools over MCP. | MCP key | 200 JSON-RPC; 202 empty |

### Invocation keys, image tasks, billing, and feedback

| Method and path | Purpose | Credential | Response |
| --- | --- | --- | --- |
| `GET /api/v1/api-keys` | List invocation-key metadata without returning key secrets. | OAuth; runtime key policy | 200 JSON |
| `POST /api/v1/api-keys` | Create an invocation key and return its secret once. | OAuth; runtime key policy | 201 JSON |
| `DELETE /api/v1/api-keys/{keyID}` | Revoke an invocation key. | OAuth; runtime key policy | 204 empty |
| `POST /api/v1/api-keys/{keyID}/rotate` | Rotate a key and return the replacement secret once. | OAuth; runtime key policy | 201 JSON |
| `POST /v1/images/inputs` | Upload a reference image for a later generation or edit. Request: multipart. | Model key | 201 JSON |
| `POST /v1/images/generations` | Queue an asynchronous image generation task. | Model key | 202 JSON |
| `POST /v1/images/edits` | Queue an asynchronous image editing task. | Model key | 202 JSON |
| `GET /v1/images/tasks/{id}` | Poll the caller's image task and read its results when available. | Model key | 200 JSON |
| `GET /v1/images/outputs/{id}` | Download an image result owned by the calling key's user. | Model key | 200 image |
| `GET /api/v1/billing/account` | Read the caller's credit account and balances. | OAuth | 200 JSON |
| `GET /api/v1/billing/entries` | Page through the caller's usage charges and refunds. | OAuth | 200 JSON |
| `POST /api/v1/feedback` | Submit feedback with text, screenshots, or both. Request: multipart. | OAuth | 200 JSON; 201 JSON |

### Cloud environments

| Method and path | Purpose | Credential | Response |
| --- | --- | --- | --- |
| `GET /api/v1/system-images` | List ready system images that administrators have published. | environment:read | 200 JSON |
| `GET /api/v1/environment-specifications` | Read the full list of selectable cloud computer specifications. | environment:read | 200 JSON |
| `GET /api/v1/environment-hosts` | List execution hosts available to the caller. | environment:read | 200 JSON |
| `GET /api/v1/environments` | List the caller's cloud environments. | environment:read | 200 JSON |
| `POST /api/v1/environments` | Queue creation of an environment using a selected specification and version. | environment:manage | 202 JSON |
| `GET /api/v1/environments/{id}` | Read the caller's environment and its current state. | environment:read | 200 JSON |
| `DELETE /api/v1/environments/{id}` | Queue removal of the runtime instance while retaining persistent storage. | environment:manage | 202 JSON |
| `GET /api/v1/environments/{id}/runtime` | Read the environment's runtime version and available upgrade information. | environment:read | 200 JSON |
| `POST /api/v1/environments/{id}/runtime/upgrade` | Queue an in-place runtime upgrade for a stopped environment. | environment:manage | 202 JSON |
| `GET /api/v1/environments/{id}/operations` | List operations on the caller's environment. | environment:read | 200 JSON |
| `POST /api/v1/environments/{id}/stop` | Queue a stop for the selected environment. | environment:manage | 202 JSON |
| `POST /api/v1/environments/{id}/start` | Queue a start for the selected stopped environment. | environment:manage | 202 JSON |

### Sessions, devices, remote relay, and files

| Method and path | Purpose | Credential | Response |
| --- | --- | --- | --- |
| `GET /api/v1/sessions` | List the caller's cross-device session summaries without message bodies. | session:read | 200 JSON |
| `GET /api/v1/sessions/{id}` | Read the caller's session summary by ID. | session:read | 200 JSON |
| `PUT /api/v1/sessions/{id}` | Create or update a snapshot of session metadata. | session reporting authorization | 200 JSON |
| `POST /api/v1/sessions/{id}/turns` | Append a batch of completed session-turn reports. | session reporting authorization | 200 JSON |
| `GET /api/v1/endpoints` | Read the caller's endpoint directory; the remote directory requires device:connect. | OAuth | 200 JSON |
| `GET /api/v1/endpoint-bridge` | Prove device identity and establish a control or data tunnel. | device:bind; publish also device:publish | 101 WebSocket / binary yamux |
| `POST /api/v1/endpoints/{machine_id}/connections` | Create or renew a scoped connection ticket for a target device. | device:connect + requested scopes | 200 JSON |
| `GET /api/v1/endpoints/{machine_id}/proxy/terminal` | Attach to a terminal through the target's data tunnel. | Runtime ticket + session:control | 101 terminal WebSocket |
| `GET /api/v1/endpoints/{machine_id}/proxy/{path}` | Forward an allowed target WebSocket, MCP stream, or file read. | Runtime ticket | 101 WebSocket; 200 forwarded stream; 206 range |
| `POST /api/v1/endpoints/{machine_id}/proxy/{path}` | Forward an allowed session, resource, interaction, or MCP request. | Runtime ticket | 200 forwarded response |
| `PUT /api/v1/endpoints/{machine_id}/proxy/{path}` | Stream data into an approved target upload slot. | Runtime ticket | 200 forwarded response |
| `HEAD /api/v1/endpoints/{machine_id}/proxy/{path}` | Probe a target file or upload offset without fetching a body. | Runtime ticket | 200 forwarded headers only |
| `DELETE /api/v1/endpoints/{machine_id}/proxy/{path}` | Forward an MCP session-close request to the target. | Runtime ticket | 200 forwarded response |
| `GET /api/v1/endpoints/connect` | Establish a native client's endpoint bridge. | OAuth Bearer only | 101 WebSocket / JSON frames |
| `DELETE /api/v1/endpoints/{machine_id}` | Remove a remote execution registration. | OAuth | 204 empty |
| `PUT /api/v1/endpoints/{machine_id}` | Register or update metadata for one of the caller's devices. | OAuth | 200 JSON |
| `GET /api/v1/endpoints/{machine_id}` | Read one of the caller's registered endpoints. | OAuth | 200 JSON |
| `PATCH /api/v1/endpoints/{machine_id}` | Change a registered endpoint's display alias. | OAuth | 200 JSON |
| `POST /api/v1/endpoints/{machine_id}/revoke` | Revoke an endpoint and disconnect it. | device:manage for verified devices | 200 JSON |
| `POST /api/v1/endpoints/{machine_id}/restore` | Restore a revoked endpoint record without reconnecting it. | OAuth | 200 JSON |
| `GET /preview/{machine_id}/{grant}/{path}` | Serve an artifact in its isolated preview origin. | Signed preview grant | 200 artifact; 206 range |
| `HEAD /preview/{machine_id}/{grant}/{path}` | Inspect headers for an isolated preview asset without its body. | Signed preview grant | 200 headers only |
| `GET /endpoints/{machine_id}/files/{grant}/{path}` | Download a file authorized by an isolated file URL. | Signed file grant | 200 attachment; 206 range |
| `HEAD /endpoints/{machine_id}/files/{grant}/{path}` | Inspect headers for an authorized file without downloading it. | Signed file grant | 200 headers only |

### Design resources

| Method and path | Purpose | Credential | Response |
| --- | --- | --- | --- |
| `GET /api/v1/design-resources/config` | Read the design-resource source configuration. | OAuth | 200 JSON |
| `POST /api/v1/design-resources/token` | Mint a short-lived design credential for a registered device. | OAuth | 200 JSON |
| `GET /api/v1/design-resources/catalog/snapshot` | Read the current or a specified frozen design snapshot. | OAuth | 200 JSON |
| `GET /api/v1/design-resources/catalog/taxonomy` | Read frozen taxonomy, counts, and template associations. | OAuth | 200 JSON |
| `GET /api/v1/design-resources/catalog/{kind}` | List frozen resources of one design kind. | OAuth | 200 JSON |
| `GET /api/v1/design-resources/catalog/{kind}/{id}` | Read a frozen resource of one design kind. | OAuth | 200 JSON |
| `GET /api/v1/design-resources/catalog/templates/{id}/download` | Download a frozen template source ZIP. | OAuth | 200 ZIP; 206 range; 304 |
| `HEAD /api/v1/design-resources/catalog/templates/{id}/download` | Inspect a frozen template ZIP's length and ETag without downloading it. | OAuth | ZIP headers only (HEAD) |
| `GET /api/v1/design-resources/design-systems/{id}/download` | Download a frozen design system source ZIP. | OAuth | 200 ZIP; 206 range; 304 |
| `HEAD /api/v1/design-resources/design-systems/{id}/download` | Inspect a frozen design system ZIP's length and ETag without downloading it. | OAuth | ZIP headers only (HEAD) |
| `GET /api/v1/design-resources/catalog/previews/{id}/{path}` | Read protected design preview media. | Media JWT | 200 media; 206 range; 304 |
| `HEAD /api/v1/design-resources/catalog/previews/{id}/{path}` | Inspect protected design preview media headers without its body. | Media JWT | Media headers only (HEAD) |
| `GET /api/v1/design-resources/catalog/style-assets/{id}/{path}` | Read protected style asset media. | Media JWT | 200 media; 206 range; 304 |
| `HEAD /api/v1/design-resources/catalog/style-assets/{id}/{path}` | Inspect protected style asset media headers without its body. | Media JWT | Media headers only (HEAD) |

## Contract and implementation differences

These findings are from static inspection of the pinned backend. The [Chinese API notes](./README.md), [OpenAPI](./agent.yaml), and handlers describe different revisions of some behaviors. The client guidance above follows the implementation for the differences below; confirm the intended public contract before relying on an undocumented behavior.

| Area | Difference and client guidance |
| --- | --- |
| Resource lists and pagination | The [Chinese resource-read summary](./README.md#agent-资源读取) lists short response shapes. [OpenAPI pagination components](./agent.yaml#L5466) and [the resource list handler](../internal/agentconfig/resources.go#L542) include filter-aware pagination and caller-visible draft data. Use the count and array key of the individual endpoint; do not assume that a successful catalog read is an unpaged list of runnable resources. |
| Share results | The [Chinese sharing example](./README.md#用户模型与分享) describes a successful share/revoke as `204`. [The share contract](./agent.yaml#L2822) and [the handler](../internal/resource/sharing.go#L82) also allow `200` per-target results or a `202` approval receipt on share creation. Only treat an effective grant as access. |
| Expert and connector tool discovery | The [Chinese MCP notes](./README.md#mcp-代理) say expert manifests discover tools live. In this revision, [the manifest handler](../internal/agentconfig/resources.go#L624) sets snapshot mode and [the connector adapter](../internal/mcp/agent.go#L24) separates live discovery from snapshot reads. [OpenAPI](./agent.yaml#L3460) does not explain that manifest distinction and explicitly describes snapshot reads for resolution. Use the REST tools route for explicit live discovery. |
| Connector selection | The [Chinese credential notes](./README.md#connector-多凭证) say multiple usable credentials return `credential_selection_required`. [The resolver](../internal/agentconfig/resources.go#L833) emits it in `issues[]` on HTTP `200` (blocking for a required connector). Do not handle it only as an HTTP error. The connector-level test/tools and gateway routes can instead produce an HTTP error when a credential is required. |
| Knowledge-base search | [The search operation](./agent.yaml#L4833) lists `400` and `401` failures. [The search implementation](../internal/kb/search.go#L12) can also return `404 not_found` for a selected inaccessible library; the 50-library cap is enforced after expanding an empty selection as well. Send explicit readable IDs to bound the search. |
| Knowledge-base asset authentication | [The asset operation](./agent.yaml#L5158) inherits the OAuth-only security declaration, but its description and [router](../internal/app/app.go#L395) also accept browser-session auth when no Authorization header is supplied. An invalid supplied Bearer does not fall back to a cookie. |
| Image reference formats | [The Chinese image notes](./README.md#生图模型网关) include WebP. [OpenAPI for reference uploads](./agent.yaml#L4626) describes PNG/JPEG only, while [the uploader](../internal/imagegen/inputs.go#L48) accepts PNG, JPEG, and WebP. Use PNG or JPEG for the documented common subset pending contract confirmation. |
