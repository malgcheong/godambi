//! 하는 일의 진행 정도(화면의 진행 막대).
//!
//! 데몬은 재료만 모은다: 이 일에 실제로 일한 시간, 쓴 툴 수, 세션이 알려 준 단계와 남은 시간 어림, 지난 업무들의 기록.
//! 남은 시간은 세션이 스스로 어림한 값을 보인다(지난 기록으로 낸 범위는 거의 맞지 않아 글로 보이지 않는다).
//! 시계는 승인·백그라운드를 기다리는 동안 멈춘다.

use nh_proto::{MemberStatus, Progress, ProgressEstimate, ProgressStep};

/// 세션이 답 중간에 적는 단계 줄의 앞뒤. HTML 주석이라 화면에는 보이지 않는다.
pub const STEP_OPEN: &str = "<!-- nh-step:";
pub const STEP_CLOSE: &str = "-->";

/// 세션에게 단계와 걸릴 시간을 알려 달라고 하는 지침(세션 글 끝에 붙는다).
pub fn step_rules() -> String {
    format!(
        "\n## 진행 단계와 걸릴 시간\n\n\
         사용자는 화면의 진행 막대로 일이 어디쯤이고 언제 끝날지 본다. 막대와 남은 시간은 네가 알려 준 값을 따라간다.\n\n\
         - 일을 받으면 첫 툴을 쓰기 전에 쓰는 글에 아래 한 줄을 적는다. 화면에는 보이지 않고, 데몬이 읽어 막대에 쓴다.\n  \
         `{STEP_OPEN} 1/4 읽기 ~8분 {STEP_CLOSE}`\n\
         - `~8분` 은 지금부터 이 일이 끝날 때까지 네가 일하는 시간의 어림이다(`~40초`, `~1시간30분` 처럼 적는다). \
         범위 말고 가장 그럴듯한 값 하나를 적는다. 승인이나 백그라운드 작업을 기다리는 시간은 뺀다.\n\
         - 단계가 셋이 안 되는 일은 단계 없이 시간만 적는다: `{STEP_OPEN} ~2분 {STEP_CLOSE}`. \
         30초 안에 끝날 일(질문에 답하기, 한두 번 찾아보기)에는 적지 않는다.\n\
         - 다음 단계로 넘어갈 때마다 그때 쓰는 글에 번호를 올리고 남은 시간을 고쳐 다시 적는다. 단계 수가 바뀌었으면 바뀐 수로 적는다. \
         생각보다 길어질 것 같으면 단계가 그대로여도 남은 시간을 고쳐 적는다.\n\
         - 단계 이름은 10자 안쪽으로 한다.\n\
         - 화면은 단계를 이어 그린 그림으로 보인다. 이 줄은 중간에 빠질 수 있으니, 적을 때마다 `|` 뒤에 전체 단계 이름을 차례로 적는다: \
         `{STEP_OPEN} 2/4 고치기 ~6분 | 읽기·고치기·빌드·확인 {STEP_CLOSE}`\n"
    )
}

/// 단계 줄에서 읽은 것. 둘 다 없으면 잘못 적은 줄이다.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct StepNote {
    pub step: Option<ProgressStep>,
    /// 세션이 어림한 「지금부터 남은 일하는 시간」(초).
    pub left_secs: Option<u32>,
}

impl StepNote {
    pub fn is_empty(&self) -> bool {
        self.step.is_none() && self.left_secs.is_none()
    }
}

/// 글에서 단계 줄을 떼어 낸다. (그 줄을 뺀 글, 마지막 줄에서 읽은 것)
pub fn take_step(text: &str) -> (String, StepNote) {
    let mut note = StepNote::default();
    let mut kept = Vec::new();
    let mut found = false;
    for line in text.lines() {
        let t = line.trim();
        if let Some(inner) = t.strip_prefix(STEP_OPEN).and_then(|r| r.strip_suffix(STEP_CLOSE)) {
            found = true;
            let parsed = parse_note(inner);
            if !parsed.is_empty() {
                // 뒤 줄이 단계만 적었으면 앞 줄의 어림은 남긴다(반대도).
                note = StepNote { step: parsed.step.or(note.step), left_secs: parsed.left_secs.or(note.left_secs) };
            }
            continue;
        }
        kept.push(line);
    }
    if !found {
        return (text.to_owned(), note);
    }
    (kept.join("\n").trim().to_owned(), note)
}

/// `2/4 빌드 ~8분`, `2/4 빌드`, `~40초`.
fn parse_note(inner: &str) -> StepNote {
    let (inner, plan) = inner.split_once('|').unwrap_or((inner, ""));
    let mut words: Vec<&str> = inner.split_whitespace().collect();
    let mut left_secs = None;
    if let Some(at) = words.iter().rposition(|w| w.starts_with('~') || w.starts_with('약')) {
        // `~8분`, `~ 8분`, `~1시간 30분` 처럼 띄어 적어도 읽는다.
        let tail: String = words[at..].concat();
        if let Some(secs) = parse_duration(tail.trim_start_matches(['~', '약'])) {
            left_secs = Some(secs);
            words.truncate(at);
        }
    }
    StepNote { step: parse_step(&format!("{} | {plan}", words.join(" "))), left_secs }
}

/// `40초`, `8분`, `1시간30분`, `2.5분`, `90s`, `8m`, `1h30m`. 5초~12시간 밖이면 그 끝으로 맞춘다. 못 읽으면 `None`.
fn parse_duration(text: &str) -> Option<u32> {
    let mut total = 0f64;
    let mut number = String::new();
    let mut unit = String::new();
    let mut seen = false;
    let mut flush = |number: &mut String, unit: &mut String| -> Option<()> {
        if number.is_empty() && unit.is_empty() {
            return Some(());
        }
        let value: f64 = number.parse().ok()?;
        let scale = match unit.to_lowercase().as_str() {
            "초" | "s" | "sec" | "secs" => 1.0,
            "분" | "m" | "min" | "mins" => 60.0,
            "시간" | "h" | "hr" | "hrs" => 3600.0,
            _ => return None,
        };
        total += value * scale;
        seen = true;
        number.clear();
        unit.clear();
        Some(())
    };
    for c in text.trim().chars() {
        if c.is_ascii_digit() || c == '.' {
            if !unit.is_empty() {
                flush(&mut number, &mut unit)?;
            }
            number.push(c);
        } else if !c.is_whitespace() {
            if number.is_empty() {
                return None;
            }
            unit.push(c);
        }
    }
    flush(&mut number, &mut unit)?;
    if !seen || !total.is_finite() || total <= 0.0 {
        return None;
    }
    Some(total.round().clamp(5.0, 12.0 * 3600.0) as u32)
}

/// `2/4 빌드`, `2/4 빌드 | 읽기·고치기·빌드·확인`(`|` 뒤는 전체 단계 이름).
fn parse_step(inner: &str) -> Option<ProgressStep> {
    let (inner, plan) = inner.split_once('|').unwrap_or((inner, ""));
    let inner = inner.trim();
    let (count, label) = inner.split_once(char::is_whitespace).unwrap_or((inner, ""));
    let (index, total) = count.split_once('/')?;
    let (index, total): (u32, u32) = (index.trim().parse().ok()?, total.trim().parse().ok()?);
    if total == 0 || total > 50 {
        return None;
    }
    let label = clean_label(label);
    let names: Vec<String> = plan
        .split(['·', ',', '>', '→', '、'])
        .map(clean_label)
        .filter(|n| !n.is_empty())
        .take(total as usize)
        .collect();
    Some(ProgressStep { index: index.clamp(1, total), total, label, names })
}

fn clean_label(text: &str) -> String {
    text.trim().trim_matches(['「', '」', '"', '·', '-']).trim().chars().take(20).collect()
}

/// 일 하나의 진행을 따라간다. 일이 끝나면(한가함·꺼짐·실패) 버린다.
#[derive(Debug)]
pub struct Track {
    task_id: Option<i64>,
    /// 시계가 멈춰 있던 동안까지 쌓인 일한 시간.
    acc_ms: u64,
    /// 시계가 돌기 시작한 때. 멈춰 있으면 없다.
    since_ms: Option<i64>,
    tools: u32,
    step: Option<ProgressStep>,
    estimate: Option<ProgressEstimate>,
    /// 처음 받은 어림으로 본 이 일 전체의 일하는 시간(초). 끝난 뒤 실제와 견준다.
    first_total_secs: Option<u32>,
    history: Vec<[u32; 2]>,
}

impl Track {
    /// `work_ms`·`tools` 는 이 업무에 이미 쌓인 것(이어 가는 턴이면 앞 턴들 몫).
    pub fn new(task_id: Option<i64>, work_ms: u64, tools: u32, history: Vec<[u32; 2]>) -> Self {
        Self { task_id, acc_ms: work_ms, since_ms: None, tools, step: None, estimate: None, first_total_secs: None, history }
    }

    pub fn task_id(&self) -> Option<i64> {
        self.task_id
    }

    pub fn add_tool(&mut self) {
        self.tools += 1;
    }

    /// 새 단계를 받는다. 단계 이름은 앞서 받은 것과 합친다: 전체 단계를 새로 적었으면 그것을,
    /// 아니면 앞의 이름을 단계 수에 맞춰 남기고 지금 단계 이름을 그 자리에 적는다.
    pub fn set_step(&mut self, mut step: ProgressStep) {
        let total = step.total as usize;
        let mut names = if step.names.is_empty() {
            self.step.as_ref().map(|old| old.names.clone()).unwrap_or_default()
        } else {
            std::mem::take(&mut step.names)
        };
        names.resize(total, String::new());
        if !step.label.is_empty() {
            names[step.index as usize - 1] = step.label.clone();
        }
        step.names = names;
        self.step = Some(step);
    }

    /// 지금까지 실제로 일한 시간(밀리초).
    pub fn elapsed_ms(&self, now_ms: i64) -> u64 {
        self.acc_ms + self.since_ms.map_or(0, |since| (now_ms - since).max(0) as u64)
    }

    /// 세션이 어림한 남은 시간을 받는다. 이 일의 첫 어림이면 전체 어림(초)을 돌려준다(기록용).
    pub fn set_estimate(&mut self, left_secs: u32, now_ms: i64) -> Option<u32> {
        let at_ms = self.elapsed_ms(now_ms);
        self.estimate = Some(ProgressEstimate { left_secs, at_ms });
        if self.first_total_secs.is_some() {
            return None;
        }
        let total = (at_ms / 1000) as u32 + left_secs;
        self.first_total_secs = Some(total);
        Some(total)
    }

    /// 처음 어림한 전체 시간(초).
    pub fn first_total_secs(&self) -> Option<u32> {
        self.first_total_secs
    }

    /// 상태에 맞춰 시계를 돌리거나 멈추고 화면에 보낼 모습을 만든다. 일이 끝난 상태면 `None`.
    pub fn observe(&mut self, status: &MemberStatus, now_ms: i64) -> Option<Progress> {
        let paused = match status {
            MemberStatus::Starting
            | MemberStatus::Thinking
            | MemberStatus::Responding
            | MemberStatus::UsingTool { .. } => None,
            MemberStatus::WaitingPermission => Some("permission"),
            MemberStatus::Background { .. } => Some("background"),
            MemberStatus::Offline | MemberStatus::Idle | MemberStatus::Failed { .. } => return None,
        };
        match (paused, self.since_ms) {
            (None, None) => self.since_ms = Some(now_ms),
            (Some(_), Some(since)) => {
                self.acc_ms += (now_ms - since).max(0) as u64;
                self.since_ms = None;
            }
            _ => {}
        }
        Some(Progress {
            task_id: self.task_id,
            elapsed_ms: self.elapsed_ms(now_ms),
            running: paused.is_none(),
            paused: paused.map(str::to_owned),
            tools: self.tools,
            step: self.step.clone(),
            estimate: self.estimate.clone(),
            history: self.history.clone(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(index: u32, total: u32, label: &str) -> Option<ProgressStep> {
        Some(ProgressStep { index, total, label: label.into(), names: Vec::new() })
    }

    #[test]
    fn 전체_단계_이름을_읽고_모은다() {
        let read = |line: &str| take_step(&format!("<!-- nh-step: {line} -->")).1;
        let note = read("1/4 읽기 ~8분 | 읽기·고치기·빌드·확인");
        assert_eq!(note.left_secs, Some(480));
        let s = note.step.unwrap();
        assert_eq!((s.index, s.total, s.label.as_str()), (1, 4, "읽기"));
        assert_eq!(s.names, ["읽기", "고치기", "빌드", "확인"]);
        // 시간 없이, 쉼표로 적어도 읽는다.
        assert_eq!(read("2/3 고치기 | 읽기, 고치기, 확인").step.unwrap().names, ["읽기", "고치기", "확인"]);

        let mut track = Track::new(None, 0, 0, Vec::new());
        // 전체를 적지 않으면 지나간 단계 이름을 모은다.
        track.set_step(read("1/3 읽기").step.unwrap());
        track.set_step(read("2/3 고치기").step.unwrap());
        let p = track.observe(&MemberStatus::Thinking, 0).unwrap().step.unwrap();
        assert_eq!(p.names, ["읽기", "고치기", ""]);
        // 단계 수가 늘면 늘린 자리는 빈 이름이다.
        track.set_step(read("3/4 빌드").step.unwrap());
        assert_eq!(track.observe(&MemberStatus::Thinking, 0).unwrap().step.unwrap().names, ["읽기", "고치기", "빌드", ""]);
        // 전체를 새로 적으면 그것을 쓴다.
        track.set_step(read("3/4 빌드 | 읽기·고치기·빌드·보고").step.unwrap());
        assert_eq!(track.observe(&MemberStatus::Thinking, 0).unwrap().step.unwrap().names, ["읽기", "고치기", "빌드", "보고"]);
    }

    #[test]
    fn 단계_줄을_떼어_읽는다() {
        let (text, note) = take_step("빌드합니다.\n<!-- nh-step: 3/4 빌드 -->\n");
        assert_eq!(text, "빌드합니다.");
        assert_eq!(note, StepNote { step: step(3, 4, "빌드"), left_secs: None });
        // 단계 줄이 없으면 글을 건드리지 않는다.
        assert_eq!(take_step("그냥 글\n").0, "그냥 글\n");
        // 잘못 적은 줄도 떼어 내되 단계로 치지 않는다.
        assert_eq!(take_step("<!-- nh-step: 셋 -->\n글"), ("글".into(), StepNote::default()));
        // 넘치는 번호는 끝 단계로 맞춘다.
        assert_eq!(take_step("<!-- nh-step: 9/4 -->").1.step.map(|s| (s.index, s.label)), Some((4, String::new())));
    }

    #[test]
    fn 남은_시간_어림을_읽는다() {
        let read = |line: &str| take_step(&format!("<!-- nh-step: {line} -->")).1;
        assert_eq!(read("1/4 읽기 ~8분"), StepNote { step: step(1, 4, "읽기"), left_secs: Some(480) });
        // 단계 없이 시간만.
        assert_eq!(read("~40초"), StepNote { step: None, left_secs: Some(40) });
        assert_eq!(read("~1시간30분").left_secs, Some(5400));
        assert_eq!(read("2/3 시험 ~1시간 30분"), StepNote { step: step(2, 3, "시험"), left_secs: Some(5400) });
        assert_eq!(read("~ 2.5분").left_secs, Some(150));
        assert_eq!(read("약 3분").left_secs, Some(180));
        assert_eq!(read("~90s").left_secs, Some(90));
        assert_eq!(read("~1h30m").left_secs, Some(5400));
        // 너무 짧거나 길면 끝으로 맞춘다.
        assert_eq!(read("~1초").left_secs, Some(5));
        assert_eq!(read("~99시간").left_secs, Some(12 * 3600));
        // 못 읽는 어림은 버리고 단계는 살린다(이름에 붙은 채로 남는다).
        assert_eq!(read("2/4 빌드 ~금방").left_secs, None);
        assert_eq!(read("2/4 빌드 ~금방").step.map(|s| s.index), Some(2));
        assert_eq!(read("~분"), StepNote::default());
        assert_eq!(read("~0분"), StepNote::default());
        // 범위로 적으면 읽지 않는다.
        assert_eq!(read("~3-5분").left_secs, None);
        // 여러 줄이면 마지막 것을 쓰되, 빠진 쪽은 앞 줄 것을 남긴다.
        let (_, note) = take_step("<!-- nh-step: 1/3 읽기 ~5분 -->\n글\n<!-- nh-step: 2/3 고치기 -->");
        assert_eq!(note, StepNote { step: step(2, 3, "고치기"), left_secs: Some(300) });
    }

    #[test]
    fn 어림은_적은_때의_일한_시간과_함께_싣는다() {
        let mut track = Track::new(None, 0, 0, Vec::new());
        track.observe(&MemberStatus::Thinking, 0);
        // 20초 일한 뒤 「8분 남음」: 전체 어림은 500초.
        assert_eq!(track.set_estimate(480, 20_000), Some(500));
        let p = track.observe(&MemberStatus::Thinking, 30_000).unwrap();
        assert_eq!(p.estimate, Some(ProgressEstimate { left_secs: 480, at_ms: 20_000 }));
        // 고쳐 적으면 화면에는 새 값이 가고, 기록용 첫 어림은 그대로다.
        assert_eq!(track.set_estimate(60, 200_000), None);
        assert_eq!(track.first_total_secs(), Some(500));
        let p = track.observe(&MemberStatus::Thinking, 200_000).unwrap();
        assert_eq!(p.estimate, Some(ProgressEstimate { left_secs: 60, at_ms: 200_000 }));
    }

    #[test]
    fn 기다리는_동안은_시계가_멈춘다() {
        let mut track = Track::new(Some(7), 5_000, 2, vec![[30, 3]]);
        let p = track.observe(&MemberStatus::Thinking, 1_000).unwrap();
        assert_eq!((p.elapsed_ms, p.running, p.tools), (5_000, true, 2));
        let p = track.observe(&MemberStatus::WaitingPermission, 4_000).unwrap();
        assert_eq!((p.elapsed_ms, p.running, p.paused.as_deref()), (8_000, false, Some("permission")));
        // 승인을 기다린 60초는 빠진다.
        track.add_tool();
        let p = track.observe(&MemberStatus::UsingTool { tool: "Bash".into() }, 64_000).unwrap();
        assert_eq!((p.elapsed_ms, p.running, p.tools), (8_000, true, 3));
        let p = track.observe(&MemberStatus::Background { count: 1 }, 66_000).unwrap();
        assert_eq!((p.elapsed_ms, p.paused.as_deref()), (10_000, Some("background")));
        assert!(track.observe(&MemberStatus::Idle, 70_000).is_none());
    }
}
