# Feature Specification: Plan-Execute Role Filtering via Model Grouping

**Feature Branch**: `feature/039-plan-execute-role-filtering`

**Created**: 2026-12-18

**Status**: Draft

**Input**: User description: "Map combo aliases (brain/worker) to model-grouping role filters so plan-execute phases only consider capable models."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Role-aware worker pool (Priority: P1)

When plan-execute runs with model "auto", the worker phase should only consider models with tools capability and sufficient context.

**Why this priority**: Reduces timeout/context failures.

**Independent Test**: Call handlePlanExecuteChat with model "auto"; verify worker pool excludes non-tools models.

**Acceptance Scenarios**:

1. **Given** available models include reasoning-only and tools models, **When** plan-execute runs, **Then** worker phase only considers tools models.

### Edge Cases

- What happens when no tools models available? Fall back to original list.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST map combo aliases (brain/worker) to underlying model IDs before applying role filters.
- **FR-002**: System MUST apply `filterPoolForRole(models, "execute")` to worker pool when role filter enabled.
- **FR-003**: System MUST fall back to original list on filter error.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Worker phase excludes non-tools models in 100% of auto runs.

## Assumptions

- Alias resolution available via combo member resolution.
