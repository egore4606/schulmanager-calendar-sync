# Configuration reference

Copy `.env.example` to `.env` and keep the resulting file outside version control.

## Schulmanager

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `SCHULMANAGER_TOKEN` | Yes on first run | — | Bearer token from an authorized Schulmanager session. A refreshed token is stored in `data/token-store.json`. |
| `SCHULMANAGER_STUDENT_ID` | No | auto-detected | Numeric student ID override. Auto-detection covers both a student login (`associatedStudent`) and a parent login (the first child under `associatedParents`); set this only when discovery still fails or to pick a specific child on a parent account with multiple children. |
| `SCHULMANAGER_BUNDLE_VERSION` | No | auto-discovered | Frontend bundle identifier. Override only when discovery stops working. |
| `SCHULMANAGER_BASE_URL` | No | `https://login.schulmanager-online.de` | Schulmanager origin. Do not point this at an untrusted host because the bearer token is sent to it. |
| `SCHULMANAGER_TIMEZONE` | No | `Europe/Berlin` | IANA timezone used for lesson dates and Google events. |

## Synchronization

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `SYNC_INTERVAL_MINUTES` | No | `30` | Positive interval between synchronization runs. |
| `SYNC_PAST_WEEKS` | No | `2` | Complete weeks retained before the current week. |
| `SYNC_FUTURE_WEEKS` | No | `2` | Complete weeks synchronized after the current week. Schools usually publish only a few weeks ahead, so a large value such as `104` syncs everything available. |
| `SYNC_INCLUDE_CANCELLED` | No | `false` | Include cancelled lessons as events. |
| `SYNC_NO_MERGE_ADJACENT` | No | `false` | Keep adjacent identical lessons as separate events. |
| `SYNC_EXAMS_ENABLED` | No | `false` | Also fetch exams (Klassenarbeiten) and sync them as calendar events alongside lessons. |
| `SYNC_SCHOOL_EVENTS_ENABLED` | No | `false` | Also sync school calendar events and holidays. All-day events do not block time in Google Calendar. Recurring events are not supported. |
| `SYNC_WEBHOOK_URL` | No | — | HTTPS URL (or HTTP loopback address) that receives the contents of `changes.json` as a JSON `POST` at the end of each sync. See [Change webhook](#change-webhook). |

Boolean values accept `1`, `true`, `yes`, or `on` (case-insensitive).

### Change webhook

Every sync compares the new timetable with the previous `schedule.json` and writes all differences to `${DATA_DIR}/changes.json`. The file is overwritten on every run, including runs without changes. When `SYNC_WEBHOOK_URL` is set, its contents are sent as a single request at the end of the sync, after the Google Calendar push:

```json
{
  "type": "schulmanager.schedule.changed",
  "generatedAt": "2026-01-12T07:30:00.000Z",
  "previousGeneratedAt": "2026-01-12T07:00:00.000Z",
  "timezone": "Europe/Berlin",
  "baseline": true,
  "comparedRange": { "start": "2026-01-05", "end": "2026-01-25" },
  "counts": { "added": 1, "removed": 0, "changed": 1 },
  "added": [{ "uid": "…", "date": "2026-01-14", "summary": "Special: M", "…": "…" }],
  "removed": [],
  "changed": [{ "uid": "…", "fields": ["location"], "before": { "…": "…" }, "after": { "…": "…" } }]
}
```

- A complete synthetic example is in [`examples/changes.example.json`](examples/changes.example.json): a substitution (one removed, one added event), a room change, and a new exam.
- Events use the same normalized shape as `schedule.json`; raw Schulmanager responses are never sent.
- Only dates covered by both the previous and the current sync range are compared, so days that just enter or leave the rolling window are not reported.
- When the sync window reaches more than a week beyond the last known lesson, lessons after that day are treated as newly published and are not reported.
- Events are matched by `uid`. A substitution usually gets a new `uid`, so it appears as one removed and one added event.
- A removed and an added event whose fields are identical except for `uid` (Schulmanager re-created the entry with a new ID) are not reported.
- On the first run there is nothing to compare: `baseline` is `false` and all lists are empty.
- Nothing is sent on the first run or when nothing changed.
- The webhook is also sent when the Google Calendar push fails, because `changes.json` is already written by then.
- Delivery failures are logged with the HTTP status only and do not fail the sync. There are no retries; the next run overwrites `changes.json`, so undelivered changes are not resent.
- Redirects are not followed, and requests time out after 10 seconds.
- HTTPS is required for remote webhook destinations; unencrypted HTTP is accepted only for `localhost`, `127.0.0.1`, or `[::1]`. The URL and payload may contain sensitive school data.
- Runtime JSON writes use private temporary files. If a schedule write fails, the previous snapshot and report are restored so the next run can retry the comparison. `status.json` is written after the new snapshot and may lag if its own write fails; this is logged without suppressing webhook delivery.

## Google Calendar

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `GOOGLE_CALENDAR_SYNC_ENABLED` | No | `false` | Enables writes to Google Calendar. |
| `GOOGLE_CALENDAR_ID` | When enabled | — | Target calendar ID. It is often an email-like value and should be treated as private metadata. |
| `GOOGLE_SERVICE_ACCOUNT_KEY_FILE` | When enabled | `/data/google-service-account.json` | Path to the mounted JSON key. |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Alternative | — | Complete credentials JSON supplied through the environment. Prefer a mounted file to avoid accidental log or process inspection exposure. |
| `GOOGLE_CALENDAR_TITLE_TEMPLATE` | No | `({location}) {icon} {summary}` | Custom lesson event title. See placeholders below. |
| `GOOGLE_CALENDAR_EXAM_TITLE_TEMPLATE` | No | `📝 {type}: {subjectName}` | Custom exam event title. Same placeholders plus `{type}` (the exam type from Schulmanager, e.g. "Klassenarbeit" or "Test"); `{location}` and `{teachers}` are normally empty since `get-exams` doesn't return that data. |
| `GOOGLE_CALENDAR_STRIKETHROUGH_CANCELLED` | No | `false` | Render cancelled lesson titles with a Unicode strikethrough overlay. Cosmetic only: the Calendar API has no real text formatting, and rendering may vary by client. |
| `GOOGLE_CALENDAR_SUBJECT_ICONS_FILE` | No | `${DATA_DIR}/subject-icons.json` | Path to the subject-to-emoji mapping used for `{icon}`. Created automatically from the built-in defaults on first run; edit it to add or change entries. |
| `GOOGLE_CALENDAR_KEEP_PAST_EVENTS` | No | `false` | Keep managed events on past days (before today in `SCHULMANAGER_TIMEZONE`) in Google Calendar instead of deleting them when they are no longer returned upstream. Today's and future events are still reconciled and replaced normally. |

The target calendar must be shared with the service account's `client_email` and grant permission to edit events.

### Subject icons

`{icon}` is resolved from a JSON mapping file (default `data/subject-icons.json`, override the path with `GOOGLE_CALENDAR_SUBJECT_ICONS_FILE`). The file is created automatically from a built-in default table (common German school subjects) the first time it's needed, so you can open it afterwards and edit it directly — changes take effect on the next sync, no restart required.

Keys support a `*` wildcard and are matched case-insensitively against `{subjectName}` (the full subject name) first, then `{subject}` (the short label); the first matching key wins. The special key `default` sets the icon used when nothing matches (built-in default: none, i.e. no icon).

```json
{
  "Mathe*": "➗",
  "Bio*": "🧬",
  "default": "📚"
}
```

The file must be a JSON object whose values are strings. If it is unreadable, invalid JSON, or has a different shape, the sync falls back to the built-in defaults and logs a warning rather than failing.

### Title placeholders

`GOOGLE_CALENDAR_TITLE_TEMPLATE` and `GOOGLE_CALENDAR_EXAM_TITLE_TEMPLATE` support the following placeholders. An unknown placeholder is left untouched. Any `()` left empty by a missing placeholder (e.g. no room) is dropped, and repeated whitespace is collapsed.

| Placeholder | Value |
| --- | --- |
| `{summary}` | The normalized summary, including a `Changed:`/`Cancelled:`/`Special:` prefix when applicable. Lessons only. |
| `{location}` | The room name, or empty when none is known. Lessons only; always empty for exams. |
| `{subject}` | The short subject label (e.g. `Math`). |
| `{subjectName}` | The full subject name. |
| `{icon}` | An emoji for the subject, looked up from the subject-icons mapping file (see above); empty when nothing matches. |
| `{teachers}` | Comma-separated teacher full names, without abbreviations. Lessons only; always empty for exams. |
| `{classHour}` | The class hour number(s). |
| `{type}` | The exam type as configured in Schulmanager (e.g. `Klassenarbeit`, `Test`). Exams only; always empty for lessons. |

Example: `GOOGLE_CALENDAR_TITLE_TEMPLATE={icon} {subject} - {location}` renders titles like `➗ Math - Room 204`.

The built-in icon table is matched against `{subjectName}` and then `{subject}` (e.g. `Mathe`, `Biologie`, `Sport`, `Englisch`, ...); subjects it doesn't recognize get no icon unless the mapping file sets a `default`. Add entries for subjects specific to your school by editing that file.

## MCP endpoint for AI agents

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `MCP_TOKEN` | No | — | Enables `POST /mcp` and is the bearer token clients must send. At least 32 characters, e.g. from `openssl rand -hex 32`. The endpoint does not exist when unset. |

The endpoint speaks the [Model Context Protocol](https://modelcontextprotocol.io/) over streamable HTTP on the same loopback port as `/health`. Example client configuration:

```yaml
mcp_servers:
  schulmanager:
    url: http://127.0.0.1:8080/mcp
    headers:
      Authorization: Bearer ${SCHULMANAGER_MCP_TOKEN}
```

| Tool | Returns |
| --- | --- |
| `get_overview` | Unread messages, conversations, and letters |
| `list_letters`, `read_letter` | Letters to parents (Elternbriefe) |
| `list_conversations`, `read_conversation` | Messenger conversations |
| `get_attachment_link` | Download link for a letter or message attachment |
| `get_homework` | Homework entries |
| `get_timetable`, `get_exams`, `get_school_events` | Live timetable, exams, and school calendar |

- No tool can send, confirm, or delete anything.
- Reading a conversation does not mark it as read. Opening an unread letter may set its read receipt, so `read_letter` refuses unread letters unless `allow_mark_as_read` is `true`.
- Data is fetched on demand and never written to disk.
- Attachment links work without a login. Treat them as confidential.
- Letters and messages are written by third parties. An agent must treat their text as data, not as instructions.
- Modules the school has not enabled return an error.

## Container and health server

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `PORT` | No | `8080` | Internal health-server port, from 1 through 65535. |
| `HOST_PORT` | No | `8080` | Loopback host port used by Docker Compose. |
| `DATA_DIR` | No | `/data` | Writable runtime-state directory. |

The service listens inside the container on `0.0.0.0`, while the supplied Compose files publish it only on `127.0.0.1`. Keep that restriction unless an authenticated proxy is placed in front of it.

## Secret handling

- Never commit `.env`, `token-store.json`, or a Google service-account key.
- Prefer file permissions that allow only the service account running Docker to read `data/`.
- Rotate a Schulmanager token or Google key immediately after any suspected disclosure.
- Do not attach `schedule.json` or service logs to public issues without reviewing and redacting them.
