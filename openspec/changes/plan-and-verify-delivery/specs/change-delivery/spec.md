## Purpose

Record developer decisions and verify feature and release outcomes across different project technologies.

## ADDED Requirements

### Requirement: Explicit scope
The workflow SHALL collect diagram and test selections in Visual Review and QA Plan respectively, including explicit empty selections.

#### Scenario: Manual acceptance
- **WHEN** a developer chooses no automated tests
- **THEN** the workflow still requires approved criteria and evidence for each scenario

### Requirement: Phase review
The workflow SHALL require an approved plan and review of each phase before accepting the whole change.

#### Scenario: Multiple phases
- **WHEN** one phase depends on another
- **THEN** the prerequisite must have an accepted review before its dependent phase can be accepted

### Requirement: Execution evidence
The workflow SHALL bind selected checks to the configured module, code and approved profile and require a complete QA Recheck.

#### Scenario: Missing evidence
- **WHEN** the current results omit a planned scenario
- **THEN** completion and deployment are blocked

### Requirement: Release regression
The workflow SHALL support running configured regression suites on a release commit without an active change.

#### Scenario: Multi-module release
- **WHEN** the release profile includes multiple modules
- **THEN** the report records each selected suite for that same commit
