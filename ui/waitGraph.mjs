// A task can be both a waiter and the target of another wait. Only join
// those two occurrences by task ID. A person may own unrelated work.
export function waitGraph(rows, include) {
  const nodes = [], tasks = new Map(), reviewers = new Map(), edges = [];
  const handoffs = new Map();
  function node(task, end) {
    if (task && tasks.has(task.id)) return tasks.get(task.id);
    // Reuse the reviewer only for a handoff, never for unrelated owned work.
    const reviewer = !task && (end.kind === 'review' || end.kind === 'result') && end.toId;
    if (reviewer && reviewers.has(reviewer)) return reviewers.get(reviewer);
    const entry = {
      key: task ? task.id : reviewer ? 'reviewer/' + reviewer : 'end/' + end.key, task, end,
      outgoing: [], incoming: [], level: 0, rank: Infinity, cursor: 0,
    };
    if (task) tasks.set(task.id, entry);
    if (reviewer) reviewers.set(reviewer, entry);
    nodes.push(entry);
    return entry;
  }
  // Build the recorded paths first so a pending action can continue from
  // the correct recipient even when the input is in a different order.
  for (const row of rows) {
    if (['review', 'result', 'scope'].includes(row.kind)) handoffs.set(row.p.id, node(null, row));
  }
  for (const row of rows) {
    let from, to;
    const handoff = (row.kind === 'reviewer' || row.kind === 'confirm') && handoffs.get(row.p.id);
    if (handoff && handoff.end.toId === row.fromId) {
      // The next action is not a reverse dependency on the submitter.
      from = handoff;
      to = node(null, row);
    } else if (row.context) {
      from = node(null, row);
      from.key = 'member/' + row.fromId;
      from.memberId = row.fromId;
      to = row.p ? node(row.target || row.p) : node(null, row);
    } else {
      from = node(row.p);
      to = row.target ? node(row.target) : handoffs.get(row.p.id) ?? node(null, row);
    }
    const edge = { from, to, row, rank: edges.length };
    from.outgoing.push(edge);
    to.incoming.push(edge);
    to.rank = Math.min(to.rank, edge.rank);
    edges.push(edge);
  }

  // A department filter keeps complete paths through matching edges. Never
  // follow a shared ancestor sideways into an unrelated branch.
  if (include) {
    const visible = traceWait(edges.filter((e) => include(e.row)));
    if (visible.size < edges.length) return waitGraph(rows.filter((_, i) => visible.has(edges[i])));
  }

  // Dependencies are acyclic, but an evidence request can point back to a
  // task in the same chain. Keep that edge as an explicit loop endpoint.
  const order = [];
  for (const root of [...nodes.filter((n) => !n.incoming.length), ...nodes]) {
    if (root.visited) continue;
    const stack = [root];
    while (stack.length) {
      const n = stack.at(-1);
      n.visited = true;
      const e = n.outgoing[n.cursor++];
      if (!e) {
        n.done = true;
        n.cursor = 0;
        order.push(stack.pop());
        continue;
      }
      if (e.to.visited && !e.to.done) {
        e.to.incoming = e.to.incoming.filter((item) => item !== e);
        e.to = node(null, e.row);
        e.to.loop = true;
        e.to.incoming.push(e);
      }
      if (!e.to.visited) stack.push(e.to);
    }
  }

  // Longest path puts each shared prerequisite to the right of ALL its
  // dependants. Give it a single card, even with multiple incoming arrows.
  let levels = 0;
  for (let i = order.length - 1; i >= 0; i--) {
    const n = order[i];
    for (const e of n.outgoing) {
      if (e.to.level > n.level) continue;
      e.to.level = n.level + 1;
      e.to.parent = e;
      levels = Math.max(levels, e.to.level);
    }
  }
  for (const n of order) {
    for (const e of n.outgoing) {
      // Adjacent paths into the same prerequisite avoid crossing siblings.
      e.rank = Math.min(e.rank, e.to.rank);
      n.rank = Math.min(n.rank, e.rank);
    }
    n.outgoing.sort((a, b) => a.rank - b.rank);
    n.group = n.outgoing[0]?.to.group ?? { rank: Infinity };
    n.group.rank = Math.min(n.group.rank, n.rank);
  }

  // Allocate one lane per leaf. Extra routes to shared tasks get a clear
  // lane of their own, rather than redrawing the entire downstream tree.
  let lanes = 0;
  const roots = nodes.filter((n) => !n.parent).sort((a, b) => a.group.rank - b.group.rank || a.rank - b.rank);
  for (const root of roots) {
    const stack = [root];
    while (stack.length) {
      const n = stack.at(-1);
      const e = n.outgoing[n.cursor++];
      if (e) {
        if (e.to.parent === e) stack.push(e.to);
        else e.lane = lanes++;
      } else {
        n.lane = n.outgoing.length ? (n.outgoing[0].lane + n.outgoing.at(-1).lane) / 2 : lanes++;
        if (n.parent) n.parent.lane = n.lane;
        stack.pop();
      }
    }
  }
  return { nodes, edges, levels, lanes };
}

export function traceWait(selected) {
  const trace = new Set(selected);
  for (const [direction, next] of [['incoming', 'from'], ['outgoing', 'to']]) {
    const reachable = new Set(selected);
    for (const edge of reachable) {
      for (const e of edge[next][direction]) {
        // A shared reviewer has one pending action. A different submission
        // ends at the reviewer, not at that unrelated task.
        const action = direction === 'outgoing' ? e : edge;
        if (action.row.kind === 'reviewer' && edge.row.p.id !== e.row.p.id) continue;
        trace.add(e);
        reachable.add(e);
      }
    }
  }
  return trace;
}
