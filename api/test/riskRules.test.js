// AIW-6-3 / 6-4 — the deterministic half of risk reporting.
//
// These rules are what lets a report say "3 issues are overdue" as a fact rather than an opinion,
// so they are tested as arithmetic: fixed clock, fixed inputs, exact findings.

const test = require('node:test')
const assert = require('node:assert')

const rules = require('../src/services/riskRules')

const NOW = new Date('2026-08-14T00:00:00Z')
const daysAgo = (n) => new Date(NOW.getTime() - n * 86400000).toISOString()
const daysAhead = (n) => new Date(NOW.getTime() + n * 86400000).toISOString()

function issue(over = {}) {
  return {
    code: 'FON-1',
    title: 't',
    status: 'in_progress',
    priority: 'medium',
    assigneeId: 'u1',
    updatedAt: daysAgo(1),
    ...over,
  }
}

const rulesOf = (i) => rules.evaluateIssue(i, NOW).map(f => f.rule)

test('a healthy issue produces no findings', () => {
  assert.deepEqual(rulesOf(issue()), [])
})

test('a done issue is never at risk', () => {
  // Even one that is overdue and untouched for a year — it is finished.
  const i = issue({ status: 'done', endDate: daysAgo(400), updatedAt: daysAgo(400) })
  assert.deepEqual(rulesOf(i), [])
})

test('overdue counts the days past the deadline', () => {
  const found = rules.evaluateIssue(issue({ endDate: daysAgo(5) }), NOW)
  const overdue = found.find(f => f.rule === 'overdue')
  assert.equal(overdue.severity, 'high')
  assert.equal(overdue.evidence.daysOverdue, 5)
})

test('due_soon fires inside the threshold and not outside it', () => {
  assert.ok(rulesOf(issue({ endDate: daysAhead(2) })).includes('due_soon'))
  assert.ok(rulesOf(issue({ endDate: daysAhead(rules.THRESHOLDS.dueSoonDays) })).includes('due_soon'))
  assert.ok(!rulesOf(issue({ endDate: daysAhead(rules.THRESHOLDS.dueSoonDays + 1) })).includes('due_soon'))
})

test('a deadline today is due_soon, not overdue', () => {
  // The boundary people notice: "due today" must not be reported as late.
  const found = rulesOf(issue({ endDate: NOW.toISOString() }))
  assert.ok(found.includes('due_soon'))
  assert.ok(!found.includes('overdue'))
})

test('a quiet backlog item is not stalled', () => {
  // The backlog sitting still is the backlog working. Flagging it would bury the real signals.
  const i = issue({ status: 'backlog', priority: 'medium', updatedAt: daysAgo(90) })
  assert.deepEqual(rulesOf(i), [])
})

test('an in-progress issue going quiet is stalled', () => {
  const i = issue({ status: 'in_progress', updatedAt: daysAgo(rules.THRESHOLDS.staleDays) })
  assert.ok(rulesOf(i).includes('stalled'))
})

test('a quiet urgent issue is stalled whatever its status', () => {
  const i = issue({ status: 'backlog', priority: 'urgent', updatedAt: daysAgo(20) })
  assert.ok(rulesOf(i).includes('stalled'))
})

test('long silence escalates severity', () => {
  const short = rules.evaluateIssue(issue({ updatedAt: daysAgo(15) }), NOW)
    .find(f => f.rule === 'stalled')
  const long = rules.evaluateIssue(issue({ updatedAt: daysAgo(60) }), NOW)
    .find(f => f.rule === 'stalled')
  assert.equal(short.severity, 'medium')
  assert.equal(long.severity, 'high')
})

test('an urgent issue with nobody on it is flagged', () => {
  assert.ok(rulesOf(issue({ priority: 'urgent', assigneeId: null })).includes('urgent_unassigned'))
  // A medium-priority issue without an assignee is ordinary triage, not a risk.
  assert.ok(!rulesOf(issue({ priority: 'medium', assigneeId: null })).includes('urgent_unassigned'))
})

test('an issue can carry several findings at once', () => {
  const found = rulesOf(
    issue({ priority: 'urgent', assigneeId: null, endDate: daysAgo(3), isBlocked: true })
  )
  assert.ok(found.includes('overdue'))
  assert.ok(found.includes('blocked'))
  assert.ok(found.includes('urgent_unassigned'))
})

test('evaluateAll sorts worst first and drops healthy issues', () => {
  const list = [
    issue({ code: 'A' }),
    issue({ code: 'B', endDate: daysAhead(1) }),
    issue({ code: 'C', endDate: daysAgo(10), isBlocked: true }),
  ]
  const out = rules.evaluateAll(list, NOW)
  assert.deepEqual(out.map(o => o.code), ['C', 'B'])
  assert.equal(out[0].topSeverity, 'high')
})

test('every finding carries the evidence behind it', () => {
  // A risk the user cannot verify is one they learn to ignore.
  const out = rules.evaluateAll([issue({ endDate: daysAgo(2), isBlocked: true })], NOW)
  for (const f of out[0].findings) {
    assert.ok(f.rule, 'finding needs a rule name')
    assert.ok(f.message, 'finding needs a human-readable message')
    assert.ok(f.evidence && Object.keys(f.evidence).length, `${f.rule} has no evidence`)
  }
})

test('a malformed date does not throw', () => {
  assert.doesNotThrow(() => rules.evaluateIssue(issue({ endDate: 'not-a-date' }), NOW))
  assert.doesNotThrow(() => rules.evaluateIssue(issue({ updatedAt: null }), NOW))
})

// ── AIW-5-8: failing test names pulled out of a run log ───────────────────────

const { _internals } = require('../src/services/intentExecutors/attachRunResult')

test('node:test failures are extracted by name', () => {
  const log = 'ok 1 - passes\nnot ok 2 - the budget test\nnot ok 3 - another one\n'
  assert.deepEqual(_internals.extractFailures(log), ['the budget test', 'another one'])
})

test('pytest, cargo and go formats are recognized', () => {
  assert.ok(_internals.extractFailures('FAILED tests/test_auth.py::test_login').includes('tests/test_auth.py::test_login'))
  assert.ok(_internals.extractFailures('    sandbox::tests::a_thing ... FAILED').includes('sandbox::tests::a_thing'))
  assert.ok(_internals.extractFailures('--- FAIL: TestLogin (0.01s)').includes('TestLogin'))
})

test('a passing log yields nothing', () => {
  assert.deepEqual(_internals.extractFailures('ok 1 - a\nok 2 - b\n'), [])
})

test('duplicates collapse and the list is capped', () => {
  // A run with hundreds of failures usually has one cause; listing them all buries it.
  const many = Array.from({ length: 60 }, (_, i) => `not ok ${i} - t${i}`).join('\n')
  assert.equal(_internals.extractFailures(many).length, 20)
  assert.deepEqual(_internals.extractFailures('not ok 1 - same\nnot ok 2 - same\n'), ['same'])
})
