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

  const validEdges = edges.filter(([source, target]) =>
    Number.isInteger(source) && Number.isInteger(target)
    && source >= 0 && source < count && target >= 0 && target < count,
  );
  const degree = new Float64Array(count);
  for (const [source, target] of validEdges) {
    degree[source] += 1;
    degree[target] += 1;
  }
  const iterations = Math.max(2, Math.min(24, Math.floor(240000 / count)));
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
    for (let i = 0; i < count; i++) {
      let fx = -x[i]! * 0.0015;
      let fy = -y[i]! * 0.0015;
      let sampled = 0;
      for (let dx = -1; dx <= 1; dx++) {
        if (sampled >= 32) break;
        for (let dy = -1; dy <= 1; dy++) {
          const neighbors = cells.get(`${cellX[i]! + dx},${cellY[i]! + dy}`);
          if (!neighbors) continue;
          for (const j of neighbors) {
            if (j === i) continue;
            interactions++;
            sampled++;
            const deltaX = x[i]! - x[j]!;
            const deltaY = y[i]! - y[j]!;
            const distanceSquared = deltaX * deltaX + deltaY * deltaY + 0.01;
            const force = 22 / distanceSquared;
            fx += deltaX * force;
            fy += deltaY * force;
            if (sampled >= 32) break;
          }
          if (sampled >= 32) break;
        }
      }
      vx[i] = (vx[i]! + fx * cooling) * 0.72;
      vy[i] = (vy[i]! + fy * cooling) * 0.72;
    }
    for (const [source, target] of validEdges) {
      interactions++;
      const dx = x[target]! - x[source]!;
      const dy = y[target]! - y[source]!;
      const distance = Math.hypot(dx, dy) || 0.001;
      const degreeScale = Math.sqrt(Math.max(1, degree[source]!) * Math.max(1, degree[target]!));
      const force = (distance - 12) * 0.8 / degreeScale;
      vx[source] += dx / distance * force;
      vy[source] += dy / distance * force;
      vx[target] -= dx / distance * force;
      vy[target] -= dy / distance * force;
    }
    for (let i = 0; i < count; i++) {
      x[i] += vx[i]!;
      y[i] += vy[i]!;
    }
  }

  return {
    x: Array.from(x, (value) => Math.round(value * 10) / 10),
    y: Array.from(y, (value) => Math.round(value * 10) / 10),
    interactions,
  };
}
