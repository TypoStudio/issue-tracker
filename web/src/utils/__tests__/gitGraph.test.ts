import { describe, expect, it } from 'vitest'

import { layoutGraph } from '../gitGraph'

describe('layoutGraph', () => {
  it('keeps a linear history in one lane', () => {
    const { rows, lanes } = layoutGraph([
      { sha: 'c', parents: ['b'] },
      { sha: 'b', parents: ['a'] },
      { sha: 'a', parents: [] },
    ])
    expect(lanes).toBe(1)
    expect(rows.map((r) => r.col)).toEqual([0, 0, 0])
    expect(rows[0]!.top).toEqual([])
    expect(rows[1]!.top).toEqual([{ from: 0, to: 0, color: 0 }])
    expect(rows[2]!.bottom).toEqual([])
  })

  it('opens a lane for a merged branch and joins it at the fork point', () => {
    // m merges f into the mainline; both come from a.
    const { rows, lanes } = layoutGraph([
      { sha: 'm', parents: ['b', 'f'] },
      { sha: 'f', parents: ['a'] },
      { sha: 'b', parents: ['a'] },
      { sha: 'a', parents: [] },
    ])
    expect(lanes).toBe(2)
    expect(rows[0]!.bottom).toEqual([
      { from: 0, to: 0, color: 0 },
      { from: 0, to: 1, color: 1 },
    ])
    // f sits on the second lane while the mainline passes through beside it.
    expect(rows[1]!.col).toBe(1)
    expect(rows[1]!.through).toEqual([{ lane: 0, color: 0 }])
    // b keeps its own lane down to a, where both lanes join.
    expect(rows[2]!.bottom).toEqual([{ from: 0, to: 0, color: 0 }])
    expect(rows[3]!.top).toEqual([
      { from: 0, to: 0, color: 0 },
      { from: 1, to: 0, color: 1 },
    ])
    expect(rows[3]!.through).toEqual([])
  })

  it('starts a new lane for a second branch tip', () => {
    const { rows } = layoutGraph([
      { sha: 'x', parents: ['a'] },
      { sha: 'y', parents: ['a'] },
      { sha: 'a', parents: [] },
    ])
    expect(rows[1]!.col).toBe(1)
    expect(rows[1]!.color).toBe(1)
    // Both lanes were waiting for a; it takes the first and the other curves in.
    expect(rows[2]!.top).toEqual([
      { from: 0, to: 0, color: 0 },
      { from: 1, to: 0, color: 1 },
    ])
  })
})
