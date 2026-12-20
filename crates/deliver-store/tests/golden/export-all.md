# Deliver export: one

## SPEC-001: Alpha

- Revision: 1
- Status: APPROVED

### Requirements

#### REQ-001: Alpha req

Alpha body.

- Refs:
  - REF-001 "Alpha Reference" v1 urn:ref:alpha sha256:1111111111111111111111111111111111111111111111111111111111111111
- Criteria:
  - AC-001 [SPEC] alpha spec gate
  - AC-002 [DETERMINISTIC] alpha test gate (rule: {"strict":true})
  - AC-003 [EVAL] alpha quality (threshold: 0.9, borderline_min: 0.8)

### Tasks

- TASK-001: Alpha build [DELIVERED] risk=low
  - Pinned: AC-001, AC-002
  - Artifact: urn:build:alpha aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
- TASK-002: Alpha review [NEEDS_ATTENTION] risk=medium
  - Pinned: AC-001, AC-002
  - Artifact: urn:build:review bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
- TASK-003: Alpha followup [DRAFT] risk=low
  - Pinned: AC-002
  - Depends on: TASK-001

### Receipts

- ATT-001 TASK-001 AC-001 PASS score: -
- ATT-002 TASK-001 AC-002 PASS score: -
- ATT-003 TASK-002 AC-001 PASS score: - voided: SUPERSEDED
- ATT-004 TASK-002 AC-001 PASS score: -
- ATT-005 TASK-002 AC-002 PASS score: -

### Grants

- GRT-001 TASK-001 AUTO grant_hash: <prefix>

## SPEC-002: Beta

- Revision: 1
- Status: APPROVED

### Requirements

#### REQ-002: Beta req

Beta body.

- Criteria:
  - AC-004 [DETERMINISTIC] beta test gate

### Tasks

- TASK-004: Beta build [DELIVERED] risk=low
  - Pinned: AC-004
  - Artifact: urn:build:gamma cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc
- TASK-005: Beta followup [DRAFT] risk=high
  - Pinned: AC-004

### Receipts

- ATT-006 TASK-004 AC-004 PASS score: -

### Grants

- GRT-002 TASK-004 AUTO grant_hash: <prefix>
