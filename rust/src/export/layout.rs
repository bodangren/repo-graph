//! Deterministic force layout (`export-layout.ts`).
//!
//! The simulation is chaotic, so every operation keeps the order of the TypeScript version, and the
//! transcendental functions come from the same C library that JavaScriptCore calls.

use rustc_hash::FxHashSet;
use std::f64::consts::PI;

/// Golden angle in radians; consecutive nodes start this far apart on a spiral.
const GOLDEN_ANGLE: f64 = 2.399963229728653;
/// Most neighbours that push one node away in one step.
const MAX_SAMPLES: usize = 20;

/// Fewer nodes than this do not repay the start of another thread.
const MIN_NODES_PER_THREAD: usize = 1000;

/// Nodes grouped by grid cell, each cell in ascending node order.
struct Grid {
    cells: Vec<(i32, i32)>,
    origin: (i32, i32),
    width: usize,
    /// First entry of each cell in `members`, with one end marker.
    starts: Vec<u32>,
    members: Vec<u32>,
}

impl Grid {
    fn new(x: &[f64], y: &[f64], cell_size: f64) -> Self {
        let cells: Vec<(i32, i32)> =
            x.iter().zip(y).map(|(x, y)| ((x / cell_size).floor() as i32, (y / cell_size).floor() as i32)).collect();
        let bounds = |values: &dyn Fn(&(i32, i32)) -> i32| {
            let (low, high) = cells.iter().map(values).fold((i32::MAX, i32::MIN), |(low, high), value| (low.min(value), high.max(value)));
            // A border of empty cells keeps every neighbour lookup inside the grid.
            (low - 1, (high - low + 3) as usize)
        };
        let ((left, width), (top, height)) = (bounds(&|cell| cell.0), bounds(&|cell| cell.1));
        let mut grid = Grid { cells, origin: (left, top), width, starts: vec![0; width * height + 1], members: Vec::new() };
        let slots: Vec<usize> = grid.cells.iter().map(|cell| grid.slot(cell.0, cell.1)).collect();
        for slot in &slots {
            grid.starts[slot + 1] += 1;
        }
        for index in 1..grid.starts.len() {
            grid.starts[index] += grid.starts[index - 1];
        }
        let mut next = grid.starts.clone();
        grid.members = vec![0; slots.len()];
        for (node, slot) in slots.iter().enumerate() {
            grid.members[next[*slot] as usize] = node as u32;
            next[*slot] += 1;
        }
        grid
    }

    fn slot(&self, x: i32, y: i32) -> usize {
        (y - self.origin.1) as usize * self.width + (x - self.origin.0) as usize
    }

    fn members(&self, x: i32, y: i32) -> &[u32] {
        let slot = self.slot(x, y);
        &self.members[self.starts[slot] as usize..self.starts[slot + 1] as usize]
    }

    /// Up to [`MAX_SAMPLES`] nodes around a node, in the order the simulation visits them.
    fn sample(&self, node: usize, mut visit: impl FnMut(usize)) {
        let (cell_x, cell_y) = self.cells[node];
        let mut sampled = 0;
        for dx in 0..3 {
            for dy in 0..3 {
                let neighbours = self.members(cell_x + dx - 1, cell_y + dy - 1);
                if neighbours.is_empty() {
                    continue;
                }
                let start = (node * 17 + dx as usize * 7 + dy as usize * 11) % neighbours.len();
                let (before, after) = neighbours.split_at(start);
                for other in after.iter().chain(before).take(MAX_SAMPLES - sampled) {
                    if *other as usize != node {
                        sampled += 1;
                        visit(*other as usize);
                    }
                }
                if sampled >= MAX_SAMPLES {
                    return;
                }
            }
        }
    }
}

/// Distinct edges between two different nodes, in input order.
fn distinct(edges: &[(u32, u32)]) -> Vec<(usize, usize)> {
    let mut seen = FxHashSet::default();
    edges.iter().filter(|edge| edge.0 != edge.1 && seen.insert(**edge)).map(|edge| (edge.0 as usize, edge.1 as usize)).collect()
}

/// Factor that shortens a vector of this length to at most `limit`.
fn limited(length: f64, limit: f64) -> f64 {
    if length > limit { limit / length } else { 1.0 }
}

/// `Math.round(value * 10) / 10` without a negative zero.
fn round(value: f64) -> f64 {
    let scaled = value * 10.0;
    let ceiling = scaled.ceil();
    let rounded = if ceiling - scaled > 0.5 { ceiling - 1.0 } else { ceiling } / 10.0;
    if rounded == 0.0 { 0.0 } else { rounded }
}

/// Add the push of sampled neighbours to the forces of the nodes from `first` on.
fn repel(grid: &Grid, x: &[f64], y: &[f64], first: usize, forces: &mut [(f64, f64)]) {
    for (node, total) in (first..).zip(forces) {
        grid.sample(node, |other| {
            let (dx, dy) = (x[node] - x[other], y[node] - y[other]);
            let squared = dx * dx + dy * dy;
            let distance = squared.sqrt();
            if distance < 20.0 {
                let angle = if distance > 0.0 { dy.atan2(dx) } else { (node as f64 * GOLDEN_ANGLE) % (PI * 2.0) };
                let push = (20.0 - distance) * 2.0;
                total.0 += angle.cos() * push;
                total.1 += angle.sin() * push;
            }
            let repulsion = 22.0 / (squared + 0.01);
            total.0 += dx * repulsion;
            total.1 += dy * repulsion;
        });
    }
}

/// Coordinates of `count` nodes joined by `edges`, rounded to one decimal.
pub fn compute(count: usize, edges: &[(u32, u32)]) -> Vec<(f64, f64)> {
    if count == 0 {
        return Vec::new();
    }
    let nodes = count as f64;
    let radius = nodes.sqrt() * 14.0;
    let (mut x, mut y): (Vec<f64>, Vec<f64>) = (0..count)
        .map(|index| {
            let angle = index as f64 * GOLDEN_ANGLE;
            let distance = radius * ((index as f64 + 0.5) / nodes).sqrt();
            (angle.cos() * distance, angle.sin() * distance)
        })
        .unzip();
    let mut velocity = vec![(0.0f64, 0.0f64); count];
    let edges = distinct(edges);
    let mut degree = vec![0.0f64; count];
    for (source, target) in &edges {
        degree[*source] += 1.0;
        degree[*target] += 1.0;
    }
    let iterations = (1_600_000 / count).clamp(2, 160);
    let budget = (50_000_000usize).saturating_sub(count * MAX_SAMPLES * iterations) / iterations;
    let per_step = edges.len().min(budget).min(100_000);
    let cell_size = f64::max(18.0, (radius * radius * PI / nodes).sqrt() * 3.0);

    let threads = std::thread::available_parallelism().map_or(1, |threads| threads.get()).min(count.div_ceil(MIN_NODES_PER_THREAD));
    let chunk = count.div_ceil(threads);

    for step in 0..iterations {
        let grid = Grid::new(&x, &y, cell_size);
        let cooling = 0.18 * (1.0 - step as f64 / iterations as f64);
        let mut force: Vec<(f64, f64)> = x.iter().zip(&y).map(|(x, y)| (-x * 0.0002, -y * 0.0002)).collect();
        // Each node reads only the positions of the previous step, so the split does not change any result.
        std::thread::scope(|scope| {
            let mut parts = force.chunks_mut(chunk).enumerate();
            let first = parts.next();
            for (index, part) in parts {
                let (grid, x, y) = (&grid, &x, &y);
                scope.spawn(move || repel(grid, x, y, index * chunk, part));
            }
            if let Some((_, part)) = first {
                repel(&grid, &x, &y, 0, part);
            }
        });
        for index in 0..per_step {
            let (source, target) = edges[index * edges.len() / per_step];
            let (dx, dy) = (x[target] - x[source], y[target] - y[source]);
            let distance = match dx.hypot(dy) {
                0.0 => 0.001,
                distance => distance,
            };
            let pull = (distance - 12.0) * 8.0 / degree[source].max(degree[target]).max(1.0);
            let (pull_x, pull_y) = (dx / distance * pull, dy / distance * pull);
            force[source].0 += pull_x;
            force[source].1 += pull_y;
            force[target].0 -= pull_x;
            force[target].1 -= pull_y;
        }
        for (node, (force, velocity)) in force.iter().zip(&mut velocity).enumerate() {
            let next = ((velocity.0 + force.0 * cooling) * 0.72, (velocity.1 + force.1 * cooling) * 0.72);
            let scale = limited(next.0.hypot(next.1), 4.0);
            *velocity = (next.0 * scale, next.1 * scale);
            let stride = limited(velocity.0.hypot(velocity.1), 3.0);
            x[node] += velocity.0 * stride;
            y[node] += velocity.1 * stride;
        }
    }
    x.into_iter().zip(y).map(|(x, y)| (round(x), round(y))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounds_like_javascript() {
        assert_eq!(round(0.25), 0.3);
        assert_eq!(round(-0.25), -0.2);
        assert!(round(-0.01).is_sign_positive());
    }

    #[test]
    fn matches_bun_coordinates() {
        assert!(compute(0, &[]).is_empty());
        assert_eq!(compute(1, &[(0, 0)]), [(9.8, 0.0)]);
        let edges = [(0, 1), (1, 2), (2, 0), (0, 1)];
        assert_eq!(compute(4, &edges), [(-4.8, -11.0), (-19.6, -9.3), (-13.7, -23.0), (42.1, 53.9)]);
    }
}
