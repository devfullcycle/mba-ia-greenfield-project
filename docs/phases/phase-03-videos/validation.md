---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-14T22:19:03+00:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-14T22:18:42+00:00"
issues:
  - id: IC-1
    status: resolved
    summary: "Testing guide mandates local-FS storage; phase needs real S3/MinIO"
    resolved_by: phase-03-videos/TD-03
  - id: IC-2
    status: resolved
    summary: "Arch diagram 'API → Storage: Uploads' contradicts TD-02 direct upload"
    resolved_by: phase-03-videos/TD-02
  - id: AMB-1
    status: resolved
    summary: "'rascunho' in Fase 03 vs draft→publication flow of Fase 04"
    resolved_by: phase-03-videos/TD-08
  - id: AMB-2
    status: resolved
    summary: "Who may stream/download/see non-ready videos is not stated"
    resolved_by: phase-03-videos/TD-07
  - id: AMB-3
    status: resolved
    summary: "MinIO image source/tag undefined (official images frozen)"
    resolved_by: phase-03-videos/TD-03
  - id: DG-1
    status: resolved
    summary: "JwtAuthGuard ignores tokens on @Public routes (owner view of drafts)"
    resolved_by: phase-03-videos/TD-07
  - id: OQ-1
    status: resolved
    summary: "TD-01 queue technology pending"
    resolved_by: phase-03-videos/TD-01
  - id: OQ-2
    status: resolved
    summary: "TD-02 upload strategy pending"
    resolved_by: phase-03-videos/TD-02
  - id: OQ-3
    status: resolved
    summary: "TD-03 storage layout pending"
    resolved_by: phase-03-videos/TD-03
  - id: OQ-4
    status: resolved
    summary: "TD-04 worker runtime pending"
    resolved_by: phase-03-videos/TD-04
  - id: OQ-5
    status: resolved
    summary: "TD-05 FFmpeg integration pending"
    resolved_by: phase-03-videos/TD-05
  - id: OQ-6
    status: resolved
    summary: "TD-06 unique URL identifier pending"
    resolved_by: phase-03-videos/TD-06
  - id: OQ-7
    status: resolved
    summary: "TD-07 streaming/download delivery pending"
    resolved_by: phase-03-videos/TD-07
  - id: OQ-8
    status: resolved
    summary: "TD-08 status lifecycle pending; TD-09 limits policy pending"
    resolved_by: phase-03-videos/TD-08, phase-03-videos/TD-09
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

_None._

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._

## Resolved Issues

- **IC-1** _(resolved_by phase-03-videos/TD-03)_ — Testing reference prescribed a local-filesystem storage adapter for tests; resolved by a TD-03 revision: storage, upload and streaming tests run against the real MinIO Compose service and `references/external-systems.md` is updated in the phase.
- **IC-2** _(resolved_by phase-03-videos/TD-02)_ — Architecture diagram declared `API → Storage: Uploads`; TD-02 revision requires the diagram and `CLAUDE.md` to show direct Frontend → Object Storage part upload and BullMQ/Redis as the queue.
- **AMB-1** _(resolved_by phase-03-videos/TD-08)_ — `draft` is the upload/processing lifecycle state; Fase 04 publication will be a separate attribute.
- **AMB-2** _(resolved_by phase-03-videos/TD-07)_ — Access matrix fixed: `ready` videos public (metadata, stream, download, thumbnail); non-ready only for the owner (others 404, owner 409 on media routes).
- **AMB-3** _(resolved_by phase-03-videos/TD-03)_ — Compose pins `minio/minio:RELEASE.2025-09-07T16-13-09Z`.
- **DG-1** _(resolved_by phase-03-videos/TD-07)_ — `JwtAuthGuard` gains optional authentication on `@Public()` routes (attach `request.user` when a valid token is present; never reject there).
- **OQ-1 … OQ-8** _(resolved_by phase-03-videos/TD-01 … TD-09)_ — All nine TDs decided (recommended options accepted); libraries pinned in `library-refs.md`.
