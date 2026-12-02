//! 충돌 격자 위의 길 찾기 (A*, 상하좌우 4방향).

use std::{cmp::Reverse, collections::BinaryHeap};

/// 칸 좌표 (열, 행).
pub type Cell = (u32, u32);

/// 지나갈 수 없는 칸을 적어 둔 격자.
#[derive(Debug, Clone, PartialEq)]
pub struct Grid {
    cols: u32,
    rows: u32,
    blocked: Vec<bool>,
}

impl Grid {
    pub fn new(cols: u32, rows: u32) -> Self {
        Self { cols, rows, blocked: vec![false; (cols * rows) as usize] }
    }

    pub fn cols(&self) -> u32 {
        self.cols
    }

    pub fn rows(&self) -> u32 {
        self.rows
    }

    pub fn contains(&self, cell: Cell) -> bool {
        cell.0 < self.cols && cell.1 < self.rows
    }

    fn index(&self, cell: Cell) -> usize {
        (cell.1 * self.cols + cell.0) as usize
    }

    pub fn block(&mut self, cell: Cell) {
        if self.contains(cell) {
            let index = self.index(cell);
            self.blocked[index] = true;
        }
    }

    /// 격자 밖도 막힌 것으로 본다.
    pub fn is_blocked(&self, cell: Cell) -> bool {
        !self.contains(cell) || self.blocked[self.index(cell)]
    }

    /// `from` 에서 `to` 까지의 칸 목록(양 끝 포함). 길이 없으면 `None`.
    ///
    /// 출발 칸과 도착 칸은 막혀 있어도 지나간다: 의자나 침대처럼 가구 칸 위에
    /// 자리가 놓이는 일이 흔하기 때문이다.
    pub fn find_path(&self, from: Cell, to: Cell) -> Option<Vec<Cell>> {
        if !self.contains(from) || !self.contains(to) {
            return None;
        }
        if from == to {
            return Some(vec![from]);
        }
        let size = (self.cols * self.rows) as usize;
        let mut cost = vec![u32::MAX; size];
        let mut parent = vec![usize::MAX; size];
        let mut open = BinaryHeap::new();
        let distance = |cell: Cell| cell.0.abs_diff(to.0) + cell.1.abs_diff(to.1);

        cost[self.index(from)] = 0;
        // (예상 총비용, 순번, 칸). 같은 비용이면 먼저 넣은 것부터 나오게 순번을 붙인다.
        let mut order = 0u32;
        open.push(Reverse((distance(from), order, from)));

        while let Some(Reverse((_, _, cell))) = open.pop() {
            if cell == to {
                let mut cells = vec![to];
                let mut index = self.index(to);
                while parent[index] != usize::MAX {
                    index = parent[index];
                    cells.push(((index as u32) % self.cols, (index as u32) / self.cols));
                }
                cells.reverse();
                return Some(cells);
            }
            let here = self.index(cell);
            let neighbors = [
                (cell.0.wrapping_sub(1), cell.1),
                (cell.0 + 1, cell.1),
                (cell.0, cell.1.wrapping_sub(1)),
                (cell.0, cell.1 + 1),
            ];
            for next in neighbors {
                if !self.contains(next) || (next != to && self.is_blocked(next)) {
                    continue;
                }
                let index = self.index(next);
                let next_cost = cost[here] + 1;
                if next_cost < cost[index] {
                    cost[index] = next_cost;
                    parent[index] = here;
                    order += 1;
                    open.push(Reverse((next_cost + distance(next), order, next)));
                }
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `#` 은 막힌 칸.
    fn grid(rows: &[&str]) -> Grid {
        let mut grid = Grid::new(rows[0].len() as u32, rows.len() as u32);
        for (y, row) in rows.iter().enumerate() {
            for (x, c) in row.bytes().enumerate() {
                if c == b'#' {
                    grid.block((x as u32, y as u32));
                }
            }
        }
        grid
    }

    fn assert_walkable(grid: &Grid, path: &[Cell]) {
        for pair in path.windows(2) {
            let step = pair[0].0.abs_diff(pair[1].0) + pair[0].1.abs_diff(pair[1].1);
            assert_eq!(step, 1, "한 번에 한 칸, 대각선 없이: {pair:?}");
        }
        for cell in &path[1..path.len() - 1] {
            assert!(!grid.is_blocked(*cell), "막힌 칸을 지났다: {cell:?}");
        }
    }

    #[test]
    fn 빈_격자에서는_가장_짧은_길로_간다() {
        let grid = grid(&["....", "....", "...."]);
        let path = grid.find_path((0, 0), (3, 2)).unwrap();
        assert_eq!(path.len(), 6);
        assert_eq!(path.first(), Some(&(0, 0)));
        assert_eq!(path.last(), Some(&(3, 2)));
        assert_walkable(&grid, &path);
    }

    #[test]
    fn 벽을_돌아서_간다() {
        let grid = grid(&[".#...", ".#.#.", ".#.#.", "...#."]);
        let path = grid.find_path((0, 0), (4, 3)).unwrap();
        assert_walkable(&grid, &path);
        // 아래로 돌아 가운데 통로를 올라갔다가 다시 내려오는 길뿐이다.
        assert_eq!(path.len(), 14);
    }

    #[test]
    fn 길이_없으면_없다고_한다() {
        let grid = grid(&["..#..", "..#..", "..#.."]);
        assert_eq!(grid.find_path((0, 0), (4, 2)), None);
        assert_eq!(grid.find_path((0, 0), (9, 9)), None);
    }

    #[test]
    fn 출발과_도착_칸은_막혀_있어도_된다() {
        let grid = grid(&["#..#"]);
        let path = grid.find_path((0, 0), (3, 0)).unwrap();
        assert_eq!(path, vec![(0, 0), (1, 0), (2, 0), (3, 0)]);
        assert_eq!(grid.find_path((1, 0), (1, 0)), Some(vec![(1, 0)]));
    }
}
