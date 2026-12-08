// Fixing mistakes after a sort: why one song ranks above another, which
// answers to drop, and roughly how many questions a redo will ask.
// An "answer" here is a decision history entry ({chosen, rejected, ...}) that
// the person gave or imported; inferred entries are never passed in.

/**
 * The shortest run of answers that puts `above` over `below`:
 * above > s1, s1 > s2, ..., sk > below. Empty when no answers connect them.
 * Among runs of the same length, earlier answers are preferred.
 */
export function answerChain(answers, above, below) {
  const out = new Map();
  for (const a of answers) {
    if (!out.has(a.chosen)) out.set(a.chosen, []);
    out.get(a.chosen).push(a);
  }
  const via = new Map([[above, null]]);
  let frontier = [above];
  while (frontier.length > 0 && !via.has(below)) {
    const next = [];
    for (const song of frontier) {
      for (const a of out.get(song) ?? []) {
        if (via.has(a.rejected)) continue;
        via.set(a.rejected, a);
        next.push(a.rejected);
      }
    }
    frontier = next;
  }
  if (!via.has(below) || above === below) return [];
  const chain = [];
  for (let song = below; song !== above;) {
    const a = via.get(song);
    chain.unshift(a);
    song = a.chosen;
  }
  return chain;
}

/**
 * The fewest answers to drop so that nothing left puts `above` over `below`
 * (a minimum cut, found by max flow with every answer worth 1). Dropping them
 * lets `below > above` be added without contradicting the rest.
 */
export function fewestToDrop(answers, above, below) {
  if (above === below) return [];
  const graph = new Map();
  const node = (song) => {
    if (!graph.has(song)) graph.set(song, []);
    return graph.get(song);
  };
  for (const a of answers) {
    const forward = {to: a.rejected, cap: 1, answer: a};
    const back = {to: a.chosen, cap: 0, answer: null};
    forward.rev = back;
    back.rev = forward;
    node(a.chosen).push(forward);
    node(a.rejected).push(back);
  }
  if (!graph.has(above) || !graph.has(below)) return [];

  const reach = () => {
    const via = new Map([[above, null]]);
    const queue = [above];
    while (queue.length > 0) {
      const song = queue.shift();
      for (const edge of graph.get(song)) {
        if (edge.cap > 0 && !via.has(edge.to)) {
          via.set(edge.to, edge);
          queue.push(edge.to);
        }
      }
    }
    return via;
  };

  for (let via = reach(); via.has(below); via = reach()) {
    for (let song = below; song !== above;) {
      const edge = via.get(song);
      edge.cap -= 1;
      edge.rev.cap += 1;
      song = edge.rev.to;
    }
  }

  const reached = reach();
  const cut = [];
  for (const song of reached.keys()) {
    for (const edge of graph.get(song)) {
      if (edge.answer && edge.cap === 0 && !reached.has(edge.to)) cut.push(edge.answer);
    }
  }
  return answers.filter(a => cut.includes(a));
}

function moveAbove(order, song, target) {
  const out = order.filter(s => s !== song);
  out.splice(out.indexOf(target), 0, song);
  return out;
}

function moveBelow(order, song, target) {
  const out = order.filter(s => s !== song);
  out.splice(out.indexOf(target) + 1, 0, song);
  return out;
}

/**
 * Plausible ways the person might answer a redo, as full rankings to answer
 * from: the current ranking, and for each dropped answer (up to 4) the loser
 * moved just above the winner, or the winner just below the loser. A new
 * answer in `added` is applied to each.
 */
export function answerModels(ranking, dropped, added = []) {
  const fix = (order) => {
    let out = order;
    for (const a of added) {
      if (out.indexOf(a.chosen) > out.indexOf(a.rejected)) out = moveAbove(out, a.chosen, a.rejected);
    }
    return out;
  };
  const models = [fix(ranking)];
  let allFlipped = ranking;
  for (const d of dropped.slice(0, 4)) {
    if (!ranking.includes(d.chosen) || !ranking.includes(d.rejected)) continue;
    models.push(fix(moveAbove(ranking, d.rejected, d.chosen)));
    models.push(fix(moveBelow(ranking, d.chosen, d.rejected)));
    allFlipped = moveAbove(allFlipped, d.rejected, d.chosen);
  }
  models.push(fix(allFlipped));
  const seen = new Set();
  return models.filter(m => {
    const key = m.join('\u0000');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * How many questions a redo asks when answered from each model ranking:
 * {min, max}. `makeSorter()` gives a fresh sorter of the kind used.
 */
export async function countRedoQuestions(makeSorter, order, kept, models) {
  let min = Infinity;
  let max = 0;
  for (const model of models) {
    const rank = new Map(model.map((s, i) => [s, i]));
    const sorter = makeSorter();
    let asked = 0;
    sorter.requestUserComparison = (a, b) => {
      asked++;
      return Promise.resolve({selectedLeft: rank.get(a) < rank.get(b), type: 'decision'});
    };
    await sorter.startRedo({order, kept, numberFrom: 0});
    min = Math.min(min, asked);
    max = Math.max(max, asked);
  }
  return {min: min === Infinity ? 0 : min, max};
}

/**
 * Places each song moved between two rankings: positive is up.
 */
export function movedSongs(before, after) {
  const was = new Map(before.map((s, i) => [s, i]));
  const moved = new Map();
  after.forEach((s, i) => {
    if (was.has(s) && was.get(s) !== i) moved.set(s, was.get(s) - i);
  });
  return moved;
}
