//! 구성원 상태를 지도 위의 자리, 움직임, 동작, 말풍선으로 바꾸는 시뮬레이션.
//!
//! 시간은 바깥에서 [`Sim::tick`] 으로 흘려 준다. 그림이나 화면은 모른다.

use std::collections::VecDeque;

use nh_proto::MemberStatus;

use super::{
    Dir,
    map::{Spot, SpotKind, WorldMap},
};

/// 걷는 속도(초당 칸 수).
pub const WALK_TILES_PER_SEC: f32 = 4.0;
/// 목적지가 바뀐 뒤 이만큼 그대로여야 움직이기 시작한다.
pub const RETARGET_DEBOUNCE_SECS: f64 = 0.5;
/// 말풍선에 넣는 글자 수 상한.
pub const BUBBLE_MAX_CHARS: usize = 28;

/// 책장으로 가서 읽는 툴.
const READING_TOOLS: [&str; 5] = ["Read", "Grep", "Glob", "WebFetch", "WebSearch"];
const DOTS_STEP_SECS: f64 = 0.4;

/// 바깥(채팅 모델)에서 넘겨받는 구성원 한 명의 지금 모습.
#[derive(Debug, Clone, PartialEq)]
pub struct ActorInput {
    pub id: String,
    pub name: String,
    pub status: MemberStatus,
    /// 지금 쓰고 있는 답변의 마지막 줄.
    pub stream_line: String,
    /// 가장 최근 툴 호출의 한 줄 요약.
    pub tool_summary: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BubbleTone {
    Normal,
    /// 승인 대기. 호박색.
    Alert,
    /// 오류. 빨강.
    Error,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Bubble {
    pub text: String,
    pub tone: BubbleTone,
    /// 눈에 띄게 위아래로 흔든다.
    pub bob: bool,
}

/// 그릴 때 필요한 아바타 한 명의 모습.
#[derive(Debug, Clone, PartialEq)]
pub struct ActorView {
    pub id: String,
    pub name: String,
    /// `Hello.members` 안의 순서. 아바타 그림을 고를 때 쓴다.
    pub index: usize,
    /// 발 위치(지도 원본 픽셀).
    pub x: f32,
    pub y: f32,
    pub animation: String,
    /// 그 동작을 시작한 뒤 흐른 시간(초).
    pub elapsed: f64,
    pub bubble: Option<Bubble>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Pose {
    Sleep,
    Idle,
    Think,
    Type,
    Read,
    Alert,
    Down,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Intent {
    /// 그 종류의 자리로 가서 이 자세를 한다.
    Go(SpotKind, Pose),
    /// 지금 있는 곳에 바로 멈춰 이 자세를 한다.
    Hold(Pose),
}

fn intent_of(status: &MemberStatus) -> Intent {
    match status {
        MemberStatus::Offline => Intent::Go(SpotKind::Rest, Pose::Sleep),
        MemberStatus::Idle => Intent::Go(SpotKind::Lounge, Pose::Idle),
        MemberStatus::Starting | MemberStatus::Thinking | MemberStatus::Background { .. } => {
            Intent::Go(SpotKind::Desk, Pose::Think)
        }
        MemberStatus::Responding => Intent::Go(SpotKind::Desk, Pose::Type),
        MemberStatus::UsingTool { tool } if READING_TOOLS.contains(&tool.as_str()) => {
            Intent::Go(SpotKind::Shelf, Pose::Read)
        }
        MemberStatus::UsingTool { .. } => Intent::Go(SpotKind::Desk, Pose::Type),
        MemberStatus::WaitingPermission => Intent::Hold(Pose::Alert),
        MemberStatus::Failed { .. } => Intent::Hold(Pose::Down),
    }
}

fn pose_animation(pose: Pose, facing: Dir) -> String {
    match pose {
        Pose::Sleep => "sleep".into(),
        Pose::Idle => format!("idle_{}", facing.as_str()),
        Pose::Think => "think".into(),
        Pose::Type => "sit_type".into(),
        Pose::Read => "read".into(),
        Pose::Alert => "alert".into(),
        Pose::Down => "down".into(),
    }
}

/// 확정됐거나 후보인 목적지.
#[derive(Debug, Clone, Copy)]
struct Goal {
    kind: SpotKind,
    slot: usize,
    x: f32,
    y: f32,
    facing: Dir,
}

impl PartialEq for Goal {
    fn eq(&self, other: &Self) -> bool {
        self.kind == other.kind && self.slot == other.slot
    }
}

#[derive(Debug)]
struct Actor {
    id: String,
    name: String,
    index: usize,
    status: MemberStatus,
    stream_line: String,
    tool_summary: String,
    x: f32,
    y: f32,
    facing: Dir,
    goal: Goal,
    /// 바꾸려는 목적지와 그것을 처음 본 시각.
    pending: Option<(Goal, f64)>,
    /// 남은 경유점.
    route: VecDeque<(f32, f32)>,
    animation: String,
    animation_since: f64,
}

impl Actor {
    fn at_goal(&self) -> bool {
        self.route.is_empty() && self.x == self.goal.x && self.y == self.goal.y
    }
}

pub struct Sim {
    now: f64,
    actors: Vec<Actor>,
}

impl Default for Sim {
    fn default() -> Self {
        Self::new()
    }
}

impl Sim {
    pub fn new() -> Self {
        Self { now: 0.0, actors: Vec::new() }
    }

    /// 구성원 목록과 상태를 새로 받는다. 순서가 곧 자리 번호다.
    pub fn set_inputs(&mut self, map: &WorldMap, inputs: &[ActorInput]) {
        let mut old: Vec<Actor> = std::mem::take(&mut self.actors);
        for (index, input) in inputs.iter().enumerate() {
            let existing = old.iter().position(|actor| actor.id == input.id).map(|at| old.swap_remove(at));
            let actor = match existing {
                Some(mut actor) => {
                    actor.name.clone_from(&input.name);
                    actor.index = index;
                    actor.status = input.status.clone();
                    actor.stream_line.clone_from(&input.stream_line);
                    actor.tool_summary.clone_from(&input.tool_summary);
                    self.retarget(map, &mut actor);
                    actor
                }
                None => self.spawn(map, index, input),
            };
            self.actors.push(actor);
        }
    }

    /// 처음 보는 구성원은 걸어오지 않고 제자리에서 나타난다.
    fn spawn(&self, map: &WorldMap, index: usize, input: &ActorInput) -> Actor {
        let kind = match intent_of(&input.status) {
            Intent::Go(kind, _) => kind,
            // 멈춰 있어야 하는 상태로 처음 나타나면 책상에 둔다.
            Intent::Hold(_) => SpotKind::Desk,
        };
        let center = map.cell_center((map.grid.cols() / 2, map.grid.rows() / 2));
        let goal = resolve_goal(map, kind, index, center);
        let mut actor = Actor {
            id: input.id.clone(),
            name: input.name.clone(),
            index,
            status: input.status.clone(),
            stream_line: input.stream_line.clone(),
            tool_summary: input.tool_summary.clone(),
            x: goal.x,
            y: goal.y,
            facing: goal.facing,
            goal,
            pending: None,
            route: VecDeque::new(),
            animation: String::new(),
            animation_since: self.now,
        };
        actor.animation = choose_animation(&actor);
        actor
    }

    /// 상태가 바뀐 구성원의 목적지를 다시 본다.
    fn retarget(&self, map: &WorldMap, actor: &mut Actor) {
        match intent_of(&actor.status) {
            Intent::Hold(_) => {
                // 바로 멈춘다. 목적지는 기억해 두었다가 풀리면 이어 간다.
                actor.route.clear();
                actor.pending = None;
            }
            Intent::Go(kind, _) => {
                // 이미 책장으로 가는 중이면 다른 책장으로 갈아타지 않는다.
                let keep = |goal: &Goal| kind == SpotKind::Shelf && goal.kind == SpotKind::Shelf;
                let desired = match &actor.pending {
                    Some((goal, _)) if keep(goal) => *goal,
                    _ if keep(&actor.goal) => actor.goal,
                    _ => resolve_goal(map, kind, actor.index, (actor.x, actor.y)),
                };
                if desired == actor.goal {
                    actor.pending = None;
                    // 가다가 멈췄던 경우: 같은 곳이니 기다리지 않고 이어 간다.
                    if !actor.at_goal() && actor.route.is_empty() {
                        route_to_goal(map, actor);
                    }
                } else if actor.pending.as_ref().is_none_or(|(goal, _)| *goal != desired) {
                    actor.pending = Some((desired, self.now));
                }
            }
        }
    }

    /// 시간을 `dt` 초 흘린다.
    pub fn tick(&mut self, map: &WorldMap, dt: f32) {
        self.now += dt.max(0.0) as f64;
        let now = self.now;
        let speed = WALK_TILES_PER_SEC * map.tile_w.min(map.tile_h) as f32;
        for actor in &mut self.actors {
            if let Some((goal, since)) = actor.pending
                && now - since >= RETARGET_DEBOUNCE_SECS
            {
                actor.pending = None;
                actor.goal = goal;
                route_to_goal(map, actor);
            }

            let mut budget = speed * dt.max(0.0);
            while budget > 0.0 {
                let Some(&(tx, ty)) = actor.route.front() else {
                    break;
                };
                let (dx, dy) = (tx - actor.x, ty - actor.y);
                let distance = (dx * dx + dy * dy).sqrt();
                if let Some(facing) = Dir::from_delta(dx, dy) {
                    actor.facing = facing;
                }
                if distance <= budget {
                    actor.x = tx;
                    actor.y = ty;
                    budget -= distance;
                    actor.route.pop_front();
                } else {
                    actor.x += dx / distance * budget;
                    actor.y += dy / distance * budget;
                    budget = 0.0;
                }
            }
            if actor.at_goal() && actor.pending.is_none() && matches!(intent_of(&actor.status), Intent::Go(..)) {
                actor.facing = actor.goal.facing;
            }

            let animation = choose_animation(actor);
            if animation != actor.animation {
                actor.animation = animation;
                actor.animation_since = now;
            }
        }
    }

    pub fn now(&self) -> f64 {
        self.now
    }

    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.actors.is_empty()
    }

    /// 지금 모습. 구성원 순서 그대로다.
    pub fn views(&self) -> Vec<ActorView> {
        self.actors
            .iter()
            .map(|actor| ActorView {
                id: actor.id.clone(),
                name: actor.name.clone(),
                index: actor.index,
                x: actor.x,
                y: actor.y,
                animation: actor.animation.clone(),
                elapsed: self.now - actor.animation_since,
                bubble: bubble_of(actor, self.now),
            })
            .collect()
    }
}

fn choose_animation(actor: &Actor) -> String {
    if !actor.route.is_empty() {
        return format!("walk_{}", actor.facing.as_str());
    }
    match intent_of(&actor.status) {
        Intent::Hold(pose) => pose_animation(pose, actor.facing),
        Intent::Go(_, pose) if actor.at_goal() && actor.pending.is_none() => pose_animation(pose, actor.goal.facing),
        // 아직 자리에 가지 않았다(목적지가 굳기를 기다리는 중). 하던 자세를 유지하되,
        // 걷기나 멈춤 자세였다면 서 있는 모습으로 바꾼다.
        Intent::Go(..) => {
            let keep = !actor.animation.is_empty()
                && !actor.animation.starts_with("walk_")
                && actor.animation != "alert"
                && actor.animation != "down";
            if keep { actor.animation.clone() } else { format!("idle_{}", actor.facing.as_str()) }
        }
    }
}

/// 그 종류의 자리 가운데 이 구성원 몫을 고른다.
fn resolve_goal(map: &WorldMap, kind: SpotKind, index: usize, from: (f32, f32)) -> Goal {
    // 그 종류가 지도에 하나도 없으면 다른 종류로 대신한다.
    let fallbacks = [kind, SpotKind::Desk, SpotKind::Lounge, SpotKind::Rest, SpotKind::Shelf];
    let Some(kind) = fallbacks.into_iter().find(|kind| !map.spots.of(*kind).is_empty()) else {
        // 자리가 전혀 없는 지도: 지금 있는 곳에 둔다.
        return Goal { kind, slot: 0, x: from.0, y: from.1, facing: Dir::Down };
    };
    let spots = map.spots.of(kind);
    let slot = if kind == SpotKind::Shelf { nearest_shelf(map, spots, from) } else { index % spots.len() };
    let spot = spots[slot];
    Goal { kind, slot, x: spot.x, y: spot.y, facing: spot.facing }
}

/// 걸어서 가장 가까운 책장. 갈 수 있는 책장이 없으면 직선으로 가장 가까운 것.
fn nearest_shelf(map: &WorldMap, shelves: &[Spot], from: (f32, f32)) -> usize {
    let start = map.cell_at(from.0, from.1);
    let by_walk = shelves
        .iter()
        .enumerate()
        .filter_map(|(slot, spot)| {
            map.grid.find_path(start, map.cell_at(spot.x, spot.y)).map(|path| (path.len(), slot))
        })
        .min();
    if let Some((_, slot)) = by_walk {
        return slot;
    }
    let straight = |spot: &Spot| (spot.x - from.0).powi(2) + (spot.y - from.1).powi(2);
    (0..shelves.len()).min_by(|a, b| straight(&shelves[*a]).total_cmp(&straight(&shelves[*b]))).unwrap_or(0)
}

/// 확정된 목적지까지 길을 잡는다. 길이 없으면 바로 옮겨 놓는다.
fn route_to_goal(map: &WorldMap, actor: &mut Actor) {
    actor.route.clear();
    let start = map.cell_at(actor.x, actor.y);
    let end = map.cell_at(actor.goal.x, actor.goal.y);
    match map.grid.find_path(start, end) {
        Some(cells) => {
            // 출발 칸과 도착 칸의 한가운데는 건너뛴다: 지금 위치에서 다음 칸으로,
            // 마지막 칸에서는 자리 좌표로 곧장 간다.
            let middle = cells.len().saturating_sub(1).max(1);
            for cell in cells.iter().take(middle).skip(1) {
                actor.route.push_back(map.cell_center(*cell));
            }
            if (actor.x, actor.y) != (actor.goal.x, actor.goal.y) {
                actor.route.push_back((actor.goal.x, actor.goal.y));
            }
        }
        None => {
            actor.x = actor.goal.x;
            actor.y = actor.goal.y;
            actor.facing = actor.goal.facing;
        }
    }
}

fn bubble_of(actor: &Actor, now: f64) -> Option<Bubble> {
    let normal = |text: String| Some(Bubble { text, tone: BubbleTone::Normal, bob: false });
    match &actor.status {
        MemberStatus::Offline => normal("zZ".into()),
        MemberStatus::Idle => None,
        MemberStatus::Starting | MemberStatus::Thinking | MemberStatus::Background { .. } => normal(dots(now)),
        MemberStatus::Responding => {
            if actor.stream_line.trim().is_empty() {
                normal(dots(now))
            } else {
                normal(truncate(actor.stream_line.trim(), BUBBLE_MAX_CHARS))
            }
        }
        MemberStatus::UsingTool { tool } => {
            let text = if actor.tool_summary.trim().is_empty() {
                tool.clone()
            } else {
                format!("{tool} {}", actor.tool_summary.trim())
            };
            normal(truncate(&text, BUBBLE_MAX_CHARS))
        }
        MemberStatus::WaitingPermission => Some(Bubble { text: "!".into(), tone: BubbleTone::Alert, bob: true }),
        MemberStatus::Failed { message } => {
            let text = if message.trim().is_empty() { "오류".to_string() } else { truncate(message.trim(), BUBBLE_MAX_CHARS) };
            Some(Bubble { text, tone: BubbleTone::Error, bob: false })
        }
    }
}

/// 점이 하나에서 셋까지 차례로 늘어난다.
fn dots(now: f64) -> String {
    ".".repeat(1 + ((now / DOTS_STEP_SECS) as usize) % 3)
}

/// 글자 수가 넘치면 자르고 말줄임표를 붙인다.
pub fn truncate(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let mut cut: String = text.chars().take(max_chars.saturating_sub(1)).collect();
    cut.push('…');
    cut
}

/// 글의 마지막 비어 있지 않은 줄.
pub fn last_nonempty_line(text: &str) -> &str {
    text.lines().rev().map(str::trim).find(|line| !line.is_empty()).unwrap_or("")
}

/// 클릭한 지도 좌표에 있는 아바타. 겹치면 앞에(아래쪽에) 있는 쪽.
/// `frame` 은 아바타의 (프레임 너비, 높이, 발 기준점 x, y) 를 돌려준다.
pub fn hit_test<'a>(
    views: &'a [ActorView],
    frame: impl Fn(&ActorView) -> Option<(u32, u32, i32, i32)>,
    x: f32,
    y: f32,
) -> Option<&'a ActorView> {
    views
        .iter()
        .filter(|view| {
            frame(view).is_some_and(|(width, height, anchor_x, anchor_y)| {
                let left = view.x - anchor_x as f32;
                let top = view.y - anchor_y as f32;
                x >= left && x < left + width as f32 && y >= top && y < top + height as f32
            })
        })
        .max_by(|a, b| a.y.total_cmp(&b.y))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::{map::Spots, path::Grid};
    use image::RgbaImage;

    const TILE: f32 = 16.0;

    fn spot(col: u32, row: u32, facing: Dir) -> Spot {
        Spot { x: (col as f32 + 0.5) * TILE, y: (row as f32 + 0.5) * TILE, facing }
    }

    /// 10x4 칸. 책상은 왼쪽 위, 쉼터는 오른쪽 위, 잠자리는 왼쪽 아래, 책장은 양 끝 아래.
    fn map() -> WorldMap {
        WorldMap {
            tile_w: 16,
            tile_h: 16,
            grid: Grid::new(10, 4),
            spots: Spots {
                desk: vec![spot(0, 0, Dir::Up), spot(1, 0, Dir::Up)],
                lounge: vec![spot(8, 0, Dir::Left), spot(9, 0, Dir::Down)],
                rest: vec![spot(0, 3, Dir::Down)],
                shelf: vec![spot(2, 3, Dir::Up), spot(9, 3, Dir::Up)],
            },
            under: RgbaImage::new(1, 1),
            above: RgbaImage::new(1, 1),
        }
    }

    fn input(id: &str, status: MemberStatus) -> ActorInput {
        ActorInput { id: id.into(), name: id.to_uppercase(), status, stream_line: String::new(), tool_summary: String::new() }
    }

    fn tool(name: &str) -> MemberStatus {
        MemberStatus::UsingTool { tool: name.into() }
    }

    /// 0.05초씩 `secs` 초를 흘린다.
    fn run(sim: &mut Sim, map: &WorldMap, secs: f32) {
        for _ in 0..(secs / 0.05).round() as usize {
            sim.tick(map, 0.05);
        }
    }

    fn only(sim: &Sim) -> ActorView {
        sim.views().remove(0)
    }

    fn at(view: &ActorView, spot: Spot) -> bool {
        view.x == spot.x && view.y == spot.y
    }

    #[test]
    fn 처음_나타날_때는_상태에_맞는_자리에_바로_선다() {
        let map = map();
        let mut sim = Sim::new();
        sim.set_inputs(
            &map,
            &[
                input("a", MemberStatus::Offline),
                input("b", MemberStatus::Idle),
                input("c", MemberStatus::Thinking),
                input("d", MemberStatus::Responding),
            ],
        );
        sim.tick(&map, 0.05);
        let views = sim.views();
        // 자리는 구성원 순서를 자리 수로 나눈 나머지로 고른다.
        assert!(at(&views[0], map.spots.rest[0]));
        assert_eq!(views[0].animation, "sleep");
        assert!(at(&views[1], map.spots.lounge[1]));
        assert_eq!(views[1].animation, "idle_down");
        assert!(at(&views[2], map.spots.desk[0]));
        assert_eq!(views[2].animation, "think");
        assert!(at(&views[3], map.spots.desk[1]));
        assert_eq!(views[3].animation, "sit_type");
    }

    #[test]
    fn 목적지가_바뀌면_잠깐_기다렸다가_걸어간다() {
        let map = map();
        let mut sim = Sim::new();
        sim.set_inputs(&map, &[input("a", MemberStatus::Thinking)]);
        sim.tick(&map, 0.05);

        sim.set_inputs(&map, &[input("a", MemberStatus::Idle)]);
        run(&mut sim, &map, 0.4);
        // 아직 0.5초가 안 됐다: 책상에 그대로, 하던 자세 그대로.
        let view = only(&sim);
        assert!(at(&view, map.spots.desk[0]));
        assert_eq!(view.animation, "think");

        run(&mut sim, &map, 0.3);
        let view = only(&sim);
        assert!(view.x > map.spots.desk[0].x, "걷기 시작했어야 한다");
        assert_eq!(view.animation, "walk_right");

        // 책상(0,0)에서 쉼터(8,0)까지 8칸, 초당 4칸이면 2초.
        run(&mut sim, &map, 2.0);
        let view = only(&sim);
        assert!(at(&view, map.spots.lounge[0]));
        // 도착하면 자리가 정한 방향을 본다.
        assert_eq!(view.animation, "idle_left");
    }

    #[test]
    fn 걷는_속도는_초당_네_칸이다() {
        let map = map();
        let mut sim = Sim::new();
        sim.set_inputs(&map, &[input("a", MemberStatus::Thinking)]);
        sim.set_inputs(&map, &[input("a", MemberStatus::Idle)]);
        run(&mut sim, &map, 0.5);
        let start = only(&sim).x;
        run(&mut sim, &map, 1.0);
        let moved = only(&sim).x - start;
        assert!((moved - 4.0 * TILE).abs() < 0.01, "1초에 {moved} 픽셀 움직였다");
    }

    #[test]
    fn 금방_되돌아오는_상태_변화에는_움직이지_않는다() {
        let map = map();
        let mut sim = Sim::new();
        sim.set_inputs(&map, &[input("a", MemberStatus::Thinking)]);
        sim.tick(&map, 0.05);
        // 생각 → 읽기 → 생각 이 0.5초 안에 지나간다.
        sim.set_inputs(&map, &[input("a", tool("Read"))]);
        run(&mut sim, &map, 0.3);
        sim.set_inputs(&map, &[input("a", MemberStatus::Thinking)]);
        run(&mut sim, &map, 1.0);
        let view = only(&sim);
        assert!(at(&view, map.spots.desk[0]));
        assert_eq!(view.animation, "think");
    }

    #[test]
    fn 읽는_툴은_가까운_책장으로_다른_툴은_책상에_남는다() {
        let map = map();
        let mut sim = Sim::new();
        sim.set_inputs(&map, &[input("a", MemberStatus::Thinking)]);
        sim.tick(&map, 0.05);

        sim.set_inputs(&map, &[input("a", tool("Bash"))]);
        run(&mut sim, &map, 1.0);
        let view = only(&sim);
        assert!(at(&view, map.spots.desk[0]));
        assert_eq!(view.animation, "sit_type");

        for name in READING_TOOLS {
            assert_eq!(intent_of(&tool(name)), Intent::Go(SpotKind::Shelf, Pose::Read), "{name}");
        }
        sim.set_inputs(&map, &[input("a", tool("Grep"))]);
        run(&mut sim, &map, 3.0);
        let view = only(&sim);
        // 책상(0,0)에서는 (2,3) 책장이 (9,3) 보다 가깝다.
        assert!(at(&view, map.spots.shelf[0]));
        assert_eq!(view.animation, "read");
    }

    #[test]
    fn 승인_대기는_가던_길에_바로_멈추고_풀리면_이어_간다() {
        let map = map();
        let mut sim = Sim::new();
        sim.set_inputs(&map, &[input("a", MemberStatus::Thinking)]);
        sim.set_inputs(&map, &[input("a", MemberStatus::Idle)]);
        run(&mut sim, &map, 1.0);
        let walking = only(&sim);
        assert_eq!(walking.animation, "walk_right");

        sim.set_inputs(&map, &[input("a", MemberStatus::WaitingPermission)]);
        sim.tick(&map, 0.05);
        let stopped = only(&sim);
        assert_eq!((stopped.x, stopped.y), (walking.x, walking.y));
        assert_eq!(stopped.animation, "alert");
        assert_eq!(stopped.bubble, Some(Bubble { text: "!".into(), tone: BubbleTone::Alert, bob: true }));
        run(&mut sim, &map, 2.0);
        assert_eq!(only(&sim).x, walking.x, "기다리는 동안은 움직이지 않는다");

        // 같은 목적지로 풀리면 기다리지 않고 바로 이어 걷는다.
        sim.set_inputs(&map, &[input("a", MemberStatus::Idle)]);
        sim.tick(&map, 0.05);
        assert!(only(&sim).x > walking.x);
        run(&mut sim, &map, 3.0);
        assert!(at(&only(&sim), map.spots.lounge[0]));
    }

    #[test]
    fn 책상에서_승인을_받고_나면_자세가_바로_돌아온다() {
        let map = map();
        let mut sim = Sim::new();
        sim.set_inputs(&map, &[input("a", tool("Bash"))]);
        sim.tick(&map, 0.05);
        sim.set_inputs(&map, &[input("a", MemberStatus::WaitingPermission)]);
        sim.tick(&map, 0.05);
        assert_eq!(only(&sim).animation, "alert");
        sim.set_inputs(&map, &[input("a", tool("Bash"))]);
        sim.tick(&map, 0.05);
        let view = only(&sim);
        assert!(at(&view, map.spots.desk[0]));
        assert_eq!(view.animation, "sit_type");
    }

    #[test]
    fn 오류는_그_자리에_쓰러지고_빨간_말풍선을_단다() {
        let map = map();
        let mut sim = Sim::new();
        sim.set_inputs(&map, &[input("a", MemberStatus::Idle)]);
        sim.tick(&map, 0.05);
        sim.set_inputs(&map, &[input("a", MemberStatus::Failed { message: "프로세스가 죽었습니다".into() })]);
        sim.tick(&map, 0.05);
        let view = only(&sim);
        assert!(at(&view, map.spots.lounge[0]));
        assert_eq!(view.animation, "down");
        assert_eq!(
            view.bubble,
            Some(Bubble { text: "프로세스가 죽었습니다".into(), tone: BubbleTone::Error, bob: false })
        );
    }

    #[test]
    fn 길이_없으면_건너뛴다() {
        let mut map = map();
        // 4번 열을 통째로 막아 왼쪽과 오른쪽을 가른다.
        for row in 0..4 {
            map.grid.block((4, row));
        }
        let mut sim = Sim::new();
        sim.set_inputs(&map, &[input("a", MemberStatus::Thinking)]);
        sim.tick(&map, 0.05);
        sim.set_inputs(&map, &[input("a", MemberStatus::Idle)]);
        run(&mut sim, &map, 0.6);
        let view = only(&sim);
        assert!(at(&view, map.spots.lounge[0]));
        assert_eq!(view.animation, "idle_left");
    }

    #[test]
    fn 벽을_피해_걸어간다() {
        let mut map = map();
        // 맨 아랫줄만 열어 둔 벽.
        for row in 0..3 {
            map.grid.block((4, row));
        }
        let mut sim = Sim::new();
        sim.set_inputs(&map, &[input("a", MemberStatus::Thinking)]);
        sim.tick(&map, 0.05);
        sim.set_inputs(&map, &[input("a", MemberStatus::Idle)]);
        let mut seen = Vec::new();
        for _ in 0..200 {
            sim.tick(&map, 0.05);
            let view = only(&sim);
            assert!(!map.grid.is_blocked(map.cell_at(view.x, view.y)), "벽 속을 지났다: {view:?}");
            if seen.last() != Some(&view.animation) {
                seen.push(view.animation.clone());
            }
        }
        assert!(at(&only(&sim), map.spots.lounge[0]));
        // 돌아가는 길의 모양은 여럿일 수 있다. 내려갔다 올라왔는지만 본다.
        assert_eq!(seen.first().map(String::as_str), Some("think"));
        assert_eq!(seen.last().map(String::as_str), Some("idle_left"));
        for walk in ["walk_down", "walk_right", "walk_up"] {
            assert!(seen.iter().any(|name| name == walk), "{walk} 가 없다: {seen:?}");
        }
    }

    #[test]
    fn 말풍선은_상태를_따른다() {
        let map = map();
        let mut sim = Sim::new();
        let text = |sim: &Sim| only(sim).bubble.map(|bubble| bubble.text);

        sim.set_inputs(&map, &[input("a", MemberStatus::Offline)]);
        assert_eq!(text(&sim).as_deref(), Some("zZ"));
        sim.set_inputs(&map, &[input("a", MemberStatus::Idle)]);
        assert_eq!(text(&sim), None);

        // 생각 중에는 점이 하나씩 늘었다가 돌아온다.
        sim.set_inputs(&map, &[input("a", MemberStatus::Starting)]);
        let mut seen = Vec::new();
        for _ in 0..24 {
            let now = text(&sim).unwrap();
            if seen.last() != Some(&now) {
                seen.push(now);
            }
            sim.tick(&map, 0.1);
        }
        assert_eq!(&seen[..4], [".", "..", "...", "."]);

        let mut responding = input("a", MemberStatus::Responding);
        sim.set_inputs(&map, std::slice::from_ref(&responding));
        assert!(text(&sim).unwrap().starts_with('.'), "쓴 글이 없으면 점을 보인다");
        responding.stream_line = "이 줄은 스물여덟 글자를 훌쩍 넘기도록 일부러 길게 적은 마지막 줄입니다".into();
        sim.set_inputs(&map, std::slice::from_ref(&responding));
        let shown = text(&sim).unwrap();
        assert_eq!(shown.chars().count(), BUBBLE_MAX_CHARS);
        assert!(shown.ends_with('…'));

        let mut using = input("a", tool("Bash"));
        sim.set_inputs(&map, std::slice::from_ref(&using));
        assert_eq!(text(&sim).as_deref(), Some("Bash"));
        using.tool_summary = "ls -la".into();
        sim.set_inputs(&map, std::slice::from_ref(&using));
        assert_eq!(text(&sim).as_deref(), Some("Bash ls -la"));

        sim.set_inputs(&map, &[input("a", MemberStatus::Failed { message: String::new() })]);
        assert_eq!(text(&sim).as_deref(), Some("오류"));
    }

    #[test]
    fn 동작이_바뀌면_프레임_시간이_처음부터_흐른다() {
        let map = map();
        let mut sim = Sim::new();
        sim.set_inputs(&map, &[input("a", MemberStatus::Thinking)]);
        run(&mut sim, &map, 1.0);
        assert!((only(&sim).elapsed - 1.0).abs() < 0.001);
        sim.set_inputs(&map, &[input("a", MemberStatus::Responding)]);
        sim.tick(&map, 0.05);
        let view = only(&sim);
        assert_eq!(view.animation, "sit_type");
        assert!(view.elapsed < 0.001);
    }

    #[test]
    fn 구성원이_빠지거나_순서가_바뀌면_따라간다() {
        let map = map();
        let mut sim = Sim::new();
        sim.set_inputs(&map, &[input("a", MemberStatus::Thinking), input("b", MemberStatus::Thinking)]);
        sim.tick(&map, 0.05);
        assert_eq!(sim.views().len(), 2);
        sim.set_inputs(&map, &[input("b", MemberStatus::Thinking)]);
        assert_eq!(sim.views().len(), 1);
        // b 는 이제 0번이라 0번 책상으로 옮겨 간다.
        run(&mut sim, &map, 2.0);
        let view = only(&sim);
        assert_eq!(view.index, 0);
        assert!(at(&view, map.spots.desk[0]));
        sim.set_inputs(&map, &[]);
        assert!(sim.is_empty());
    }

    #[test]
    fn 자리가_없는_지도에서도_죽지_않는다() {
        let mut map = map();
        map.spots = Spots::default();
        let mut sim = Sim::new();
        sim.set_inputs(&map, &[input("a", MemberStatus::Idle)]);
        sim.set_inputs(&map, &[input("a", tool("Read"))]);
        run(&mut sim, &map, 1.0);
        // 지도 한가운데에 그대로 있다.
        let view = only(&sim);
        assert_eq!((view.x, view.y), map.cell_center((5, 2)));

        // 한 종류만 없으면 다른 종류의 자리를 빌린다.
        let mut map = self::map();
        map.spots.rest.clear();
        let mut sim = Sim::new();
        sim.set_inputs(&map, &[input("a", MemberStatus::Offline)]);
        assert!(at(&only(&sim), map.spots.desk[0]));
    }

    #[test]
    fn 글자_다듬기() {
        assert_eq!(truncate("짧다", 5), "짧다");
        assert_eq!(truncate("가나다라마바", 5), "가나다라…");
        assert_eq!(last_nonempty_line("첫 줄\n  둘째 줄  \n\n   \n"), "둘째 줄");
        assert_eq!(last_nonempty_line(""), "");
    }

    #[test]
    fn 클릭한_자리의_아바타를_찾는다() {
        let map = map();
        let mut sim = Sim::new();
        sim.set_inputs(&map, &[input("a", MemberStatus::Thinking), input("b", MemberStatus::Thinking)]);
        let views = sim.views();
        // 16x24 프레임, 발은 (8, 22).
        let frame = |_: &ActorView| Some((16, 24, 8, 22));
        let a = map.spots.desk[0];
        assert_eq!(hit_test(&views, frame, a.x, a.y - 10.0).map(|v| v.id.as_str()), Some("a"));
        assert_eq!(hit_test(&views, frame, a.x - 9.0, a.y).map(|v| v.id.as_str()), None);
        let b = map.spots.desk[1];
        assert_eq!(hit_test(&views, frame, b.x + 7.0, b.y).map(|v| v.id.as_str()), Some("b"));
        assert_eq!(hit_test(&views, |_| None, a.x, a.y).map(|v| v.id.as_str()), None);
    }
}
