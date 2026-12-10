// Lane layout for the Git graph popup (IST-33).
//
// Input is `git log --date-order`: newest first, every child before its parents. Each row is
// drawn in its own fixed-height cell, so a row only needs to know what enters at its top edge,
// what leaves at its bottom edge, and which lanes merely pass through.

export interface GraphEdge {
  from: number
  to: number
  color: number
}

export interface GraphRow {
  /** Lane the commit's node sits in. */
  col: number
  color: number
  /** Top edge → node: lanes that were waiting for this commit. */
  top: GraphEdge[]
  /** Node → bottom edge: one per parent. */
  bottom: GraphEdge[]
  /** Lanes that belong to other commits and run straight through. */
  through: { lane: number; color: number }[]
}

export function layoutGraph(commits: { sha: string; parents: string[] }[]): {
  rows: GraphRow[]
  lanes: number
} {
  // What each lane is waiting for. A freed lane is reused rather than closed up, so a lane never
  // shifts sideways between rows and everything passing through is a straight line.
  const lanes: ({ sha: string; color: number } | null)[] = []
  let nextColor = 0
  let width = 0
  const free = () => {
    const i = lanes.indexOf(null)
    return i === -1 ? lanes.length : i
  }

  const rows = commits.map((commit) => {
    const incoming: number[] = []
    lanes.forEach((lane, i) => {
      if (lane?.sha === commit.sha) incoming.push(i)
    })
    // No lane waiting means a branch tip: it starts a lane of its own.
    const col = incoming[0] ?? free()
    const color = incoming.length ? lanes[col]!.color : nextColor++
    const top = incoming.map((from) => ({ from, to: col, color: lanes[from]!.color }))
    for (const i of incoming) lanes[i] = null

    const through: GraphRow['through'] = []
    lanes.forEach((lane, i) => {
      if (lane) through.push({ lane: i, color: lane.color })
    })

    const bottom: GraphEdge[] = []
    commit.parents.forEach((parent, index) => {
      // The first parent always continues this lane, even when another lane already awaits the
      // same commit — the two stay apart until that commit's row, where they join.
      let to = index === 0 ? col : lanes.findIndex((lane) => lane?.sha === parent)
      if (to === -1) to = free()
      // A merged-in parent that is already awaited keeps the colour of the lane it is on.
      if (index === 0) lanes[to] = { sha: parent, color }
      else if (!lanes[to]) lanes[to] = { sha: parent, color: nextColor++ }
      bottom.push({ from: col, to, color: lanes[to]!.color })
    })

    width = Math.max(width, lanes.length, col + 1)
    return { col, color, top, bottom, through }
  })

  return { rows, lanes: width }
}
