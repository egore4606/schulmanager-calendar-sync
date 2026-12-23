# Changelog

All notable changes are documented here. The project follows [Semantic Versioning](https://semver.org/) and the structure of [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.2.0] - 2026-12-23

### Added

- Automated tests, CI, CodeQL, dependency review, releases, and GHCR publication.
- English, German, and Russian project documentation.
- Community health, contribution, support, and security files.
- Parent-account student discovery with an explicit child-selection override.
- Custom Google Calendar title templates, per-subject emoji mappings, optional cancelled-title strikethrough, and support for included cancelled and replacement-event lessons.
- `GOOGLE_CALENDAR_KEEP_PAST_EVENTS` option to preserve managed Google Calendar events on past days when they disappear upstream.
- `data/changes.json` with all event changes since the previous sync, plus an optional `SYNC_WEBHOOK_URL` that receives it in one request at the end of each sync.
- Optional read-only MCP endpoint (`MCP_TOKEN`) that gives AI agents access to letters, messages, attachments, homework, timetable, exams, and school events.
- `SYNC_SCHOOL_EVENTS_ENABLED` to sync school calendar events and holidays.

### Changed

- Lessons published for the first time beyond the previously known timetable are no longer reported as changes.
- Runtime and CI now use the latest Node.js 24 LTS line.
- Raw Schulmanager response objects are removed before timetable snapshots are persisted.
- Health responses no longer contain the Google Calendar ID.
- Google API errors no longer expose calendar identifiers or upstream response bodies.
- Automatic bundle discovery follows only same-origin HTTP(S) scripts and redirects.
- Generated runtime JSON files use restrictive permissions on supported systems.
- Container defaults now use a read-only filesystem, no Linux capabilities, and an integrated health check.

### Fixed

- Managed Google Calendar events deleted outside the service are restored from Google's cancelled tombstones instead of aborting synchronization with HTTP 409.
- Bundle-version discovery accepts deferred minified assignments and searches enough same-origin frontend scripts to find late-loaded bundles.
- Schedule reports remain recoverable after interrupted disk writes; remote webhook destinations require HTTPS.

## [0.1.0] - 2026-07-11

### Added

- Initial self-hosted Schulmanager-to-Google-Calendar synchronization service.
