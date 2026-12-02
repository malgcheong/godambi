//! 예약 업무: 정한 시각에 데몬이 사용자 대신 구성원에게 메시지를 보낸다.
//!
//! 시각은 데몬 PC 의 현지 시각이다. 현지 시각과 UTC 의 차이는 SQLite 에게 묻는다(따로 시간 라이브러리를 들이지 않으려고).
//! 데몬이 꺼져 있던 동안 지나간 예약은 [`CATCH_UP_MS`] 안이면 켜지자마자 한 번 보내고, 그보다 오래됐으면 건너뛴다.

use crate::member::{Cmd, Shared};
use anyhow::{Result, bail};
use nh_proto::{Schedule, ScheduleEdit, ServerMsg};
use std::{sync::Arc, time::Duration};

/// 지나간 예약을 늦게라도 보내는 한도.
const CATCH_UP_MS: i64 = 2 * 60 * 60 * 1000;
/// 예약을 살피는 간격.
const TICK: Duration = Duration::from_secs(20);
/// 예약 글의 머리. 업무 카드에서 예약으로 온 일인 것을 알아보게 한다.
pub const PREFIX: &str = "[예약] ";

/// `HH:MM` 을 0시부터의 분으로.
fn minutes_of(time: &str) -> Option<i64> {
    let (h, m) = time.split_once(':')?;
    if h.len() != 2 || m.len() != 2 {
        return None;
    }
    let (h, m): (i64, i64) = (h.parse().ok()?, m.parse().ok()?);
    ((0..24).contains(&h) && (0..60).contains(&m)).then_some(h * 60 + m)
}

/// `YYYY-MM-DD` 를 1970-01-01 부터의 날 수로(그레고리력).
fn day_of(date: &str) -> Option<i64> {
    let mut parts = date.split('-');
    let (y, m, d): (i64, i64, i64) =
        (parts.next()?.parse().ok()?, parts.next()?.parse().ok()?, parts.next()?.parse().ok()?);
    if parts.next().is_some() || !(1..=12).contains(&m) || !(1..=31).contains(&d) || !(1970..=9999).contains(&y) {
        return None;
    }
    // Howard Hinnant 의 days_from_civil.
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    // 2월 30일 같은 날짜는 다음 달로 넘어가 버린다. 되돌려 보아 다르면 틀린 날짜다.
    (civil_of(days) == (if m <= 2 { y + 1 } else { y }, m, d)).then_some(days)
}

fn civil_of(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// 날 수의 요일(0 = 일요일). 1970-01-01 은 목요일이다.
fn weekday_of(day: i64) -> u8 {
    (day + 4).rem_euclid(7) as u8
}

/// 현지 날 `day` 의 `minutes` 분이 UTC 로 몇 밀리초인가.
fn at(day: i64, minutes: i64, offset_secs: i64) -> i64 {
    (day * 86_400 + minutes * 60 - offset_secs) * 1000
}

/// 이 예약이 `now_ms` 이후(같은 시각 포함)에 처음 울리는 시각.
pub fn next_run(schedule: &Schedule, now_ms: i64, offset_secs: i64) -> Option<i64> {
    if !schedule.enabled {
        return None;
    }
    let minutes = minutes_of(&schedule.time)?;
    if let Some(once) = &schedule.once {
        let when = at(day_of(once)?, minutes, offset_secs);
        return (when >= now_ms && schedule.last_run_ms.is_none_or(|last| last < when)).then_some(when);
    }
    let today = (now_ms / 1000 + offset_secs).div_euclid(86_400);
    (0..8)
        .map(|k| today + k)
        .filter(|day| schedule.weekdays.is_empty() || schedule.weekdays.contains(&weekday_of(*day)))
        .map(|day| at(day, minutes, offset_secs))
        .find(|when| *when >= now_ms)
}

/// 지금 보내야 하는 예약이면 그 예약 시각. 마지막으로 보낸 뒤(없으면 만든 뒤)에 울렸어야 했고,
/// 그 시각이 [`CATCH_UP_MS`] 안이어야 한다.
pub fn due(schedule: &Schedule, created_ms: i64, now_ms: i64, offset_secs: i64) -> Option<i64> {
    if !schedule.enabled {
        return None;
    }
    let minutes = minutes_of(&schedule.time)?;
    let since = schedule.last_run_ms.unwrap_or(created_ms);
    let when = match &schedule.once {
        Some(once) => at(day_of(once)?, minutes, offset_secs),
        None => {
            let today = (now_ms / 1000 + offset_secs).div_euclid(86_400);
            // 오늘부터 거꾸로 가며 가장 최근에 울렸어야 했던 시각.
            (0..8)
                .map(|k| today - k)
                .filter(|day| schedule.weekdays.is_empty() || schedule.weekdays.contains(&weekday_of(*day)))
                .map(|day| at(day, minutes, offset_secs))
                .find(|when| *when <= now_ms)?
        }
    };
    (when <= now_ms && when > since && now_ms - when < CATCH_UP_MS).then_some(when)
}

/// 화면이 보낸 예약을 검사하고 다듬는다.
pub fn validate(edit: &mut ScheduleEdit, shared: &Shared) -> Result<()> {
    edit.text = edit.text.trim().to_owned();
    edit.time = edit.time.trim().to_owned();
    if edit.text.is_empty() {
        bail!("보낼 글을 적어 주세요");
    }
    if edit.text.chars().count() > 20_000 {
        bail!("보낼 글이 너무 길어요");
    }
    if minutes_of(&edit.time).is_none() {
        bail!("시각은 09:30 처럼 적어 주세요");
    }
    if shared.member_name(&edit.member_id).is_none() {
        bail!("식구 `{}` 를 찾을 수 없어요", edit.member_id);
    }
    edit.weekdays.sort_unstable();
    edit.weekdays.dedup();
    if edit.weekdays.iter().any(|d| *d > 6) {
        bail!("요일이 올바르지 않아요");
    }
    if edit.weekdays.len() == 7 {
        edit.weekdays.clear();
    }
    if let Some(once) = &mut edit.once {
        *once = once.trim().to_owned();
        if day_of(once).is_none() {
            bail!("날짜는 2026-11-20 처럼 적어 주세요");
        }
        edit.weekdays.clear();
    }
    Ok(())
}

/// 화면에 보낼 예약 목록(다음 시각을 채워서).
pub fn listing(shared: &Shared) -> Result<Vec<Schedule>> {
    let offset = shared.store.local_offset_secs()?;
    let now = crate::store::now_ms();
    Ok(shared
        .store
        .schedules()?
        .into_iter()
        .map(|(mut schedule, _)| {
            schedule.next_run_ms = next_run(&schedule, now, offset);
            schedule
        })
        .collect())
}

pub fn broadcast(shared: &Shared) {
    match listing(shared) {
        Ok(schedules) => shared.broadcast(ServerMsg::Schedules { schedules }),
        Err(e) => tracing::error!("예약 목록을 읽지 못했어요: {e:#}"),
    }
}

/// 예약 글을 구성원에게 보낸다.
pub fn send(shared: &Shared, schedule: &Schedule) -> Result<()> {
    let route = shared.route(&schedule.member_id).ok_or_else(|| anyhow::anyhow!("식구 `{}` 가 없어요", schedule.member_id))?;
    route
        .send(Cmd::Send { text: format!("{PREFIX}{}", schedule.text), new_task: true })
        .map_err(|_| anyhow::anyhow!("식구 `{}` 가 응답하지 않아요", schedule.member_id))
}

/// 예약을 살피는 작업. 데몬이 내려갈 때까지 돈다.
pub async fn run(shared: Arc<Shared>) {
    let mut ticker = tokio::time::interval(TICK);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        ticker.tick().await;
        if let Err(e) = tick(&shared) {
            tracing::error!("예약을 살피지 못했어요: {e:#}");
        }
    }
}

fn tick(shared: &Shared) -> Result<()> {
    let offset = shared.store.local_offset_secs()?;
    let now = crate::store::now_ms();
    let mut changed = false;
    for (schedule, created_ms) in shared.store.schedules()? {
        let Some(when) = due(&schedule, created_ms, now, offset) else { continue };
        tracing::info!(id = schedule.id, member = %schedule.member_id, late_ms = now - when, "예약 업무를 보내요");
        if let Err(e) = send(shared, &schedule) {
            tracing::warn!(id = schedule.id, "예약 업무를 보내지 못했어요: {e:#}");
        }
        // 보내지 못했어도 같은 예약을 20초마다 다시 시도하지 않게 적어 둔다.
        shared.store.mark_schedule_run(schedule.id, now, schedule.once.is_some())?;
        changed = true;
    }
    if changed {
        broadcast(shared);
    }
    // 하루에 한 번쯤은 다음 시각이 바뀐 것을 화면이 알 수 있게, 날이 바뀌는 순간에도 다시 보낸다.
    if (now / 1000 + offset).rem_euclid(86_400) < TICK.as_secs() as i64 {
        broadcast(shared);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const KST: i64 = 9 * 3600;

    fn schedule(time: &str, weekdays: &[u8], once: Option<&str>) -> Schedule {
        Schedule {
            id: 1,
            member_id: "mom".into(),
            text: "t".into(),
            time: time.into(),
            weekdays: weekdays.to_vec(),
            once: once.map(str::to_owned),
            enabled: true,
            last_run_ms: None,
            next_run_ms: None,
        }
    }

    /// 한국 시각 `date` `hh:mm` 의 UTC 밀리초.
    fn kst(date: &str, hh: i64, mm: i64) -> i64 {
        at(day_of(date).unwrap(), hh * 60 + mm, KST)
    }

    #[test]
    fn 날짜와_요일을_센다() {
        assert_eq!(day_of("1970-01-01"), Some(0));
        assert_eq!(day_of("2026-11-19"), Some(20_776));
        assert_eq!(weekday_of(day_of("2026-11-19").unwrap()), 4); // 목요일
        assert_eq!(weekday_of(day_of("2026-11-22").unwrap()), 0); // 일요일
        assert_eq!(day_of("2028-02-29").map(civil_of), Some((2028, 2, 29)));
        assert_eq!(day_of("2026-02-30"), None);
        assert_eq!(day_of("2026-13-01"), None);
        assert_eq!(day_of("어제"), None);
        assert_eq!(minutes_of("09:30"), Some(570));
        assert_eq!(minutes_of("9:30"), None);
        assert_eq!(minutes_of("24:00"), None);
    }

    #[test]
    fn 매일_예약의_다음_시각() {
        let s = schedule("09:00", &[], None);
        // 목요일 08:00 → 같은 날 09:00, 09:30 → 다음 날 09:00.
        assert_eq!(next_run(&s, kst("2026-11-19", 8, 0), KST), Some(kst("2026-11-19", 9, 0)));
        assert_eq!(next_run(&s, kst("2026-11-19", 9, 30), KST), Some(kst("2026-11-20", 9, 0)));
        // 평일만: 금요일 10시 → 월요일.
        let weekdays = schedule("09:00", &[1, 2, 3, 4, 5], None);
        assert_eq!(next_run(&weekdays, kst("2026-11-20", 10, 0), KST), Some(kst("2026-11-23", 9, 0)));
        // 꺼진 예약은 없다.
        let mut off = s.clone();
        off.enabled = false;
        assert_eq!(next_run(&off, kst("2026-11-19", 8, 0), KST), None);
    }

    #[test]
    fn 때가_된_예약만_한_번_보낸다() {
        let created = kst("2026-11-18", 12, 0);
        let mut s = schedule("09:00", &[], None);
        assert_eq!(due(&s, created, kst("2026-11-19", 8, 59), KST), None);
        assert_eq!(due(&s, created, kst("2026-11-19", 9, 0), KST), Some(kst("2026-11-19", 9, 0)));
        // 데몬이 꺼져 있다 30분 늦게 떠도 보낸다. 3시간 늦으면 건너뛴다.
        assert!(due(&s, created, kst("2026-11-19", 9, 30), KST).is_some());
        assert_eq!(due(&s, created, kst("2026-11-19", 12, 0), KST), None);
        // 보낸 뒤에는 다시 보내지 않는다.
        s.last_run_ms = Some(kst("2026-11-19", 9, 0));
        assert_eq!(due(&s, created, kst("2026-11-19", 9, 1), KST), None);
        // 만들기 전의 시각은 보내지 않는다.
        let fresh = schedule("09:00", &[], None);
        assert_eq!(due(&fresh, kst("2026-11-19", 9, 10), kst("2026-11-19", 9, 20), KST), None);
        // 그날이 고른 요일이 아니면 보내지 않는다(목요일인데 월요일만).
        let monday = schedule("09:00", &[1], None);
        assert_eq!(due(&monday, created, kst("2026-11-19", 9, 0), KST), None);
    }

    #[test]
    fn 한_번만_하는_예약() {
        let created = kst("2026-11-18", 12, 0);
        let mut s = schedule("07:30", &[], Some("2026-11-20"));
        assert_eq!(next_run(&s, kst("2026-11-19", 23, 0), KST), Some(kst("2026-11-20", 7, 30)));
        assert_eq!(due(&s, created, kst("2026-11-20", 7, 29), KST), None);
        assert_eq!(due(&s, created, kst("2026-11-20", 7, 31), KST), Some(kst("2026-11-20", 7, 30)));
        s.last_run_ms = Some(kst("2026-11-20", 7, 31));
        assert_eq!(next_run(&s, kst("2026-11-20", 7, 0), KST), None);
        assert_eq!(due(&s, created, kst("2026-11-20", 7, 40), KST), None);
    }
}
