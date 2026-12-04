/**
 * Compute stable graph coordinates with a grid-bounded force simulation.
 *
 * @param nodeCount Number of graph nodes.
 * @param edges Directed source and target index pairs.
 * @returns Coordinates rounded to one decimal and the number of evaluated interactions.
 */
export function computeLayout(
  nodeCount: number,
  edges: Array<[number, number]>,
): { x: number[]; y: number[]; interactions: number } {
  const count = Math.max(0, Math.floor(nodeCount));
  if (count === 0) return { x: [], y: [], interactions: 0 };
  const x = new Float64Array(count);
  const y = new Float64Array(count);
  const vx = new Float64Array(count);
  const vy = new Float64Array(count);
  const radius = Math.sqrt(count) * 14;
  for (let i = 0; i < count; i++) {
    const angle = i * 2.399963229728653;
    const distance = radius * Math.sqrt((i + 0.5) / count);
    x[i] = Math.cos(angle) * distance;
    y[i] = Math.sin(angle) * distance;
  }

  const edgeKeys = new Set<string>();
  const validEdges: Array<[number, number]> = [];
  for (const edge of edges) {
    if (!Array.isArray(edge) || edge.length < 2) continue;
    const [source, target] = edge;
    if (
      !Number.isInteger(source) || !Number.isInteger(target)
      || source < 0 || source >= count || target < 0 || target >= count
      || source === target
    ) continue;
    const key = `${source},${target}`;
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);
    validEdges.push([source, target]);
  }
  const degree = new Float64Array(count);
  for (const [source, target] of validEdges) {
    degree[source] += 1;
    degree[target] += 1;
  }
  const iterations = Math.max(2, Math.min(160, Math.floor(1_600_000 / count)));
  const maxRepulsionSamples = 20;
  const edgeBudget = Math.max(
    0,
    Math.floor((50_000_000 - count * maxRepulsionSamples * iterations) / iterations),
  );
  const edgesPerStep = Math.min(validEdges.length, edgeBudget, 100_000);
  let interactions = 0;
  const cellSize = Math.max(18, Math.sqrt((radius * radius * Math.PI) / count) * 3);

  for (let step = 0; step < iterations; step++) {
    const cells = new Map<string, number[]>();
    const cellX = new Int32Array(count);
    const cellY = new Int32Array(count);
    for (let i = 0; i < count; i++) {
      const cx = Math.floor(x[i]! / cellSize);
      const cy = Math.floor(y[i]! / cellSize);
      cellX[i] = cx;
      cellY[i] = cy;
      const key = `${cx},${cy}`;
      const cell = cells.get(key);
      if (cell) cell.push(i);
      else cells.set(key, [i]);
    }
    const cooling = 0.18 * (1 - step / iterations);
    const fx = new Float64Array(count);
    const fy = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      fx[i] = -x[i]! * 0.0002;
      fy[i] = -y[i]! * 0.0002;
      let sampled = 0;
      for (let dx = -1; dx <= 1; dx++) {
        if (sampled >= maxRepulsionSamples) break;
        for (let dy = -1; dy <= 1; dy++) {
          const neighbors = cells.get(`${cellX[i]! + dx},${cellY[i]! + dy}`);
          if (!neighbors) continue;
          const start = (i * 17 + (dx + 1) * 7 + (dy + 1) * 11) % neighbors.length;
          const sampleCount = Math.min(neighbors.length, maxRepulsionSamples - sampled);
          for (let offset = 0; offset < sampleCount; offset++) {
            const j = neighbors[(start + offset) % neighbors.length]!;
            if (j === i) continue;
            interactions++;
            sampled++;
            const deltaX = x[i]! - x[j]!;
            const deltaY = y[i]! - y[j]!;
            const distanceSquared = deltaX * deltaX + deltaY * deltaY;
            const distance = Math.sqrt(distanceSquared);
            if (distance < 20) {
              const angle = distance > 0
                ? Math.atan2(deltaY, deltaX)
                : (i * 2.399963229728653) % (Math.PI * 2);
              const push = (20 - distance) * 2;
              fx[i] += Math.cos(angle) * push;
              fy[i] += Math.sin(angle) * push;
            }
            const force = 22 / (distanceSquared + 0.01);
            fx[i] += deltaX * force;
            fy[i] += deltaY * force;
            if (sampled >= maxRepulsionSamples) break;
          }
          if (sampled >= maxRepulsionSamples) break;
        }
      }
    }
    for (let edgeIndex = 0; edgeIndex < edgesPerStep; edgeIndex++) {
      const selectedIndex = edgesPerStep === validEdges.length
        ? edgeIndex
        : Math.floor(edgeIndex * validEdges.length / edgesPerStep);
      const [source, target] = validEdges[selectedIndex]!;
      interactions++;
      const dx = x[target]! - x[source]!;
      const dy = y[target]! - y[source]!;
      const distance = Math.hypot(dx, dy) || 0.001;
      const degreeScale = Math.max(1, degree[source]!, degree[target]!);
      const force = (distance - 12) * 8 / degreeScale;
      fx[source] += dx / distance * force;
      fy[source] += dy / distance * force;
      fx[target] -= dx / distance * force;
      fy[target] -= dy / distance * force;
    }
    for (let i = 0; i < count; i++) {
      const nextVx = (vx[i]! + fx[i]! * cooling) * 0.72;
      const nextVy = (vy[i]! + fy[i]! * cooling) * 0.72;
      const speed = Math.hypot(nextVx, nextVy);
      const velocityLimit = 4;
      const scale = speed > velocityLimit ? velocityLimit / speed : 1;
      vx[i] = nextVx * scale;
      vy[i] = nextVy * scale;
      const dx = vx[i]!;
      const dy = vy[i]!;
      const distance = Math.hypot(dx, dy);
      const stepLimit = 3;
      const stepScale = distance > stepLimit ? stepLimit / distance : 1;
      x[i] += dx * stepScale;
      y[i] += dy * stepScale;
    }
  }

  const roundCoordinate = (value: number) => {
    const rounded = Math.round(value * 10) / 10;
    return Object.is(rounded, -0) ? 0 : rounded;
  };
  return {
    x: Array.from(x, roundCoordinate),
    y: Array.from(y, roundCoordinate),
    interactions,
  };
}
