---
name: testing
description: >-
  Test-first features and bug fixes, integration tests, and test-quality checks. Use for TDD or
  red-green-refactor requests, writing or changing tests, adding mocks, or considering test-only
  production methods.
---

# Testing and TDD

Apply these conventions before and during each cycle, not as a cleanup pass afterward.

## Context and test boundaries

Read the project's instructions and any testing standard first. Use its existing fixtures, test
helpers, naming conventions and focused test runner. Match the surrounding test framework and style
rather than migrating suites as part of unrelated work.

A seam is the public boundary where behaviour can be observed without reaching into internals.
Before writing tests, list the candidate seams and what each catches and misses, pick one, and
record the choice and what it misses in the plan.

When the interface's shape or the seam itself is in question, describe the proposed public interface
and what it exposes before choosing the seam.

## Red → green → refactor

1. Write one failing test at one agreed seam. Run it and confirm it fails for the intended missing
   behaviour, not a build, import or fixture error.
2. Implement only enough to pass that test. Do not anticipate later tests or speculative features.
3. Refactor with the test green, then rerun the affected tests.
4. Repeat in vertical slices. Do not write a batch of tests for imagined behaviour before
   implementing any of it. Testing is part of implementation; do not call untested work complete or
   merely ready for testing.

## Assertions that prove behaviour

- Test through real public interfaces, not private methods or internal structure. Names describe
  what callers can do, not which collaborator is called. Tests should survive internal refactoring.
- Use one logical assertion per test. Expected results come from an independent specification,
  worked example or known literal, not a recomputation of the implementation.
- Verify effects through the interface: write and read back through the public API rather than
  querying the storage behind it.
- Never assert merely that a mock exists or returns its configured value. Do not couple tests to
  internal call counts or order. Un-mock the component or assert the caller's real behaviour instead.
- Never add production methods solely for tests. Put test clean-up in test utilities, respecting the
  real resource owner's lifecycle.

## Dependencies and mocks

- Mock only at system boundaries: external services, time or randomness, and sometimes storage.
  Prefer a real test database or filesystem when practical. Do not mock your own classes, modules or
  internal collaborators.
- Before mocking, trace the dependency's real side effects and identify which the test requires. If
  unclear, run with the real implementation first. Replace the lower-level external operation,
  preserving required effects; never mock merely to be safe.
- Pass boundary dependencies in instead of constructing them internally. Prefer specific client
  operations over a generic dispatcher that forces conditional mock logic.
- Mock the complete real response contract, not just the fields the immediate assertion reads. Check
  the actual schema or documented response and include downstream fields. Use faithful, well-typed
  fixtures; do not bypass the contract with untyped values, loose casts or partial objects.
- When mock setup dominates the test, mocks omit real methods, or everything must be mocked, use
  real-component integration tests instead of expanding the mock scaffolding.
