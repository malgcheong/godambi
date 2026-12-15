//! 구성원 명부: `members/<id>/member.toml` 과 `PERSONA.md`, 순서(`members/order.json`).
//!
//! 화면에서 구성원을 고칠 수 있도록 데몬이 이 파일들을 직접 쓴다. 사람이 손으로 고쳐도 되고,
//! 그때는 데몬을 다시 띄우면 읽는다.

use crate::config::{self, MemberConfig};
use anyhow::{Context as _, Result, bail};
use nh_proto::{ManualInfo, Member};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

/// 데몬이 프로세스에 넘기려고 만든 글의 파일 이름(성격 글 + 명단 + 일 넘기는 법 + 매뉴얼 목록).
const PROMPT_FILE: &str = ".prompt.md";

pub fn members_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("members")
}

pub fn member_dir(data_dir: &Path, id: &str) -> PathBuf {
    members_dir(data_dir).join(id)
}

fn member_file(data_dir: &Path, id: &str) -> PathBuf {
    member_dir(data_dir, id).join("member.toml")
}

pub fn persona_path(data_dir: &Path, id: &str) -> PathBuf {
    member_dir(data_dir, id).join("PERSONA.md")
}

fn order_file(data_dir: &Path) -> PathBuf {
    members_dir(data_dir).join("order.json")
}

/// 모든 구성원에게 붙는 공통 규칙. 새 구성원의 성격 글 끝에 넣어 준다.
const COMMON_RULES: &str = "\n## 모두가 지키는 것\n\n\
- 말투는 캐릭터대로 하되, 코드·경로·수치·결론은 한 글자도 흐리지 않고 정확히 적는다.\n\
- 확인하지 않은 것은 확인하지 않았다고 말한다. \"했다\"고 말하려면 직접 돌려 본 결과가 있어야 한다.\n\
- 맡은 일이 아니거나 혼자 하기에 크면, 억지로 하지 말고 누구에게 넘기면 좋을지 말한다.\n";

/// 성격 글이 없는 새 구성원에게 써 주는 첫 글.
pub fn default_persona(member: &MemberConfig) -> String {
    let role = if member.role.trim().is_empty() { "맡은 일을 끝까지 해낸다".to_owned() } else { member.role.clone() };
    format!(
        "# {name}\n\n너는 {name}이다. 맡은 일: {role}\n\n## 일하는 방식\n\n\
         - 고치기 전에 먼저 읽는다. 추측으로 고치지 않는다.\n\
         - 다 하면 직접 돌려 보고, 돌려 본 결과를 붙여서 말한다.\n\
         - 하다가 막히면 뭐가 막혔는지, 뭘 해 봤는지 말한다.\n\n\
         ## 성격과 말투\n\n- 한국어로, 결론부터 말한다.\n{COMMON_RULES}",
        name = member.name
    )
}

/// 구성원 설정을 파일로 쓴다.
pub fn save(data_dir: &Path, member: &MemberConfig) -> Result<()> {
    member.validate()?;
    let dir = member_dir(data_dir, &member.id);
    std::fs::create_dir_all(&dir).with_context(|| format!("{} 를 만들 수 없어요", dir.display()))?;
    let body = toml::to_string(member).context("구성원 설정을 글로 바꾸지 못했어요")?;
    let text = format!("# 구성원 설정. 화면에서 고치면 데몬이 이 파일을 다시 써요.\n{body}");
    write_atomic(&member_file(data_dir, &member.id), &text)
}

pub fn read_persona(data_dir: &Path, id: &str) -> String {
    std::fs::read_to_string(persona_path(data_dir, id)).unwrap_or_default()
}

pub fn write_persona(data_dir: &Path, id: &str, text: &str) -> Result<()> {
    std::fs::create_dir_all(member_dir(data_dir, id))?;
    write_atomic(&persona_path(data_dir, id), text)
}

pub fn save_order(data_dir: &Path, ids: &[String]) -> Result<()> {
    std::fs::create_dir_all(members_dir(data_dir))?;
    write_atomic(&order_file(data_dir), &serde_json::to_string_pretty(ids)?)
}

/// 구성원을 없앤다. 폴더(성격 글 포함)는 지우지 않고 `members/.trash/` 로 옮긴다.
pub fn remove(data_dir: &Path, id: &str) -> Result<()> {
    let from = member_dir(data_dir, id);
    if !from.is_dir() {
        return Ok(());
    }
    let trash = members_dir(data_dir).join(".trash");
    std::fs::create_dir_all(&trash)?;
    let to = trash.join(format!("{id}-{}", crate::store::now_ms()));
    std::fs::rename(&from, &to).with_context(|| format!("{} 를 치우지 못했어요", from.display()))
}

/// 구성원 하나의 설정을 읽는다(폴더 이름이 id).
pub fn read_member(data_dir: &Path, id: &str) -> Result<MemberConfig> {
    let path = member_file(data_dir, id);
    let text = std::fs::read_to_string(&path).with_context(|| format!("{} 읽기 실패", path.display()))?;
    let mut member: MemberConfig = toml::from_str(&text).with_context(|| format!("{} 해석 실패", path.display()))?;
    member.id = id.to_owned();
    member.validate().with_context(|| format!("{} 의 내용이 올바르지 않아요", path.display()))?;
    Ok(member)
}

/// 휴지통에 이 id 로 치운 폴더들(`<id>-<시각>`)과 치운 시각. 최근 것부터.
pub fn trashed(data_dir: &Path, id: &str) -> Vec<(PathBuf, i64)> {
    let prefix = format!("{id}-");
    let mut found: Vec<(PathBuf, i64)> = trash_entries(data_dir)
        .into_iter()
        .filter_map(|(path, name)| Some((path, name.strip_prefix(&prefix)?.parse().ok()?)))
        .collect();
    found.sort_by_key(|(_, at)| std::cmp::Reverse(*at));
    found
}

/// 휴지통 안의 폴더들: (경로, 이름).
pub fn trash_entries(data_dir: &Path) -> Vec<(PathBuf, String)> {
    let Ok(entries) = std::fs::read_dir(members_dir(data_dir).join(".trash")) else {
        return Vec::new();
    };
    entries.flatten().filter_map(|e| Some((e.path(), e.file_name().to_str()?.to_owned()))).collect()
}

/// 휴지통에 이 id 로 치운 폴더(`<id>-<시각>`)가 있는가.
pub fn in_trash(data_dir: &Path, id: &str) -> bool {
    let prefix = format!("{id}-");
    let Ok(entries) = std::fs::read_dir(members_dir(data_dir).join(".trash")) else {
        return false;
    };
    entries.flatten().any(|e| e.file_name().to_str().is_some_and(|n| n.starts_with(&prefix)))
}

/// 쓰다가 끊겨도 반쯤 쓴 파일이 남지 않게, 옆에 쓰고 이름을 바꾼다.
pub(crate) fn write_atomic(path: &Path, text: &str) -> Result<()> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, text).with_context(|| format!("{} 쓰기 실패", tmp.display()))?;
    std::fs::rename(&tmp, path).with_context(|| format!("{} 쓰기 실패", path.display()))
}

/// 명부를 읽는다. 예전 방식(`config.toml` 의 `[[member]]`)이 있으면 먼저 파일로 옮겨 적는다.
/// 아무도 없으면 팀장 한 명을 만들어 준다.
pub fn load(data_dir: &Path, legacy: &[MemberConfig]) -> Result<Vec<MemberConfig>> {
    std::fs::create_dir_all(members_dir(data_dir))?;
    if !legacy.is_empty() {
        for member in legacy {
            if !member_file(data_dir, &member.id).exists() {
                save(data_dir, member)?;
            }
        }
        if !order_file(data_dir).exists() {
            save_order(data_dir, &legacy.iter().map(|m| m.id.clone()).collect::<Vec<_>>())?;
        }
        strip_legacy(&config::config_path(data_dir))?;
    }

    let mut found = Vec::new();
    for entry in std::fs::read_dir(members_dir(data_dir))? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || !entry.path().join("member.toml").is_file() {
            continue;
        }
        let path = entry.path().join("member.toml");
        let text = std::fs::read_to_string(&path).with_context(|| format!("{} 읽기 실패", path.display()))?;
        let mut member: MemberConfig =
            toml::from_str(&text).with_context(|| format!("{} 해석 실패", path.display()))?;
        // 폴더 이름이 곧 id 다.
        member.id = name;
        member.validate().with_context(|| format!("{} 의 내용이 올바르지 않아요", path.display()))?;
        found.push(member);
    }

    // 간단 버전: 세션은 「시키기」 로 생긴다. 아무도 없어도 그대로 둔다.

    // 적힌 순서대로, 순서에 없는 사람은 id 순으로 뒤에.
    let order: Vec<String> = std::fs::read_to_string(order_file(data_dir))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    found.sort_by(|a, b| a.id.cmp(&b.id));
    let mut ordered = Vec::with_capacity(found.len());
    for id in &order {
        if let Some(position) = found.iter().position(|m| &m.id == id) {
            ordered.push(found.remove(position));
        }
    }
    ordered.append(&mut found);
    for member in &ordered {
        member.check_cwd(data_dir)?;
        // 성격 글이 없는 사람에게는 기본 글을 써 준다. 화면에서 바로 고칠 수 있게.
        if !persona_path(data_dir, &member.id).exists() {
            write_persona(data_dir, &member.id, &default_persona(member))?;
        }
    }
    Ok(ordered)
}

/// `config.toml` 에서 구성원 블록을 지운다. 나머지 설정은 그대로 둔다(주석은 사라진다).
fn strip_legacy(config_path: &Path) -> Result<()> {
    let text = std::fs::read_to_string(config_path)?;
    let mut table: toml::Table = text.parse().context("config.toml 해석 실패")?;
    if table.remove("member").is_none() {
        return Ok(());
    }
    let backup = config_path.with_extension("toml.before-members-moved");
    if !backup.exists() {
        std::fs::copy(config_path, &backup)?;
    }
    let body = toml::to_string(&table)?;
    write_atomic(
        config_path,
        &format!(
            "# 고담비 데몬 설정. 고친 뒤 데몬을 다시 띄우면 반영돼요.\n\
             # 구성원은 화면에서 고쳐요(파일은 members/<id>/member.toml 로 옮겼어요).\n{body}"
        ),
    )
}

/// 순서를 바꾸려는 목록이 지금 구성원을 빠짐없이 한 번씩 담고 있는지 본다.
pub fn check_order(current: &[String], wanted: &[String]) -> Result<()> {
    let have: HashSet<&String> = current.iter().collect();
    let want: HashSet<&String> = wanted.iter().collect();
    if wanted.len() != current.len() || have != want {
        bail!("순서에는 지금 있는 구성원을 빠짐없이 한 번씩 적어야 해요");
    }
    Ok(())
}

/// 세션이 답 끝에 적는 「새 이름」 줄의 앞뒤. 화면은 HTML 주석을 그리지 않으므로 사용자에게 보이지 않는다.
pub const TITLE_OPEN: &str = "<!-- nh-title:";
pub const TITLE_CLOSE: &str = "-->";

/// 세션 이름이 하는 일을 따라가게 하는 지침. 데몬이 따로 모델을 부르지 않고, 세션이 답 끝에 한 줄 적게 한다.
fn title_rules(me: &MemberConfig) -> String {
    format!(
        "\n## 세션 이름\n\n\
         처음 정해진 이 세션의 이름은 「{name}」, 범위는 「{role}」 이다. 사용자는 세션 목록에서 이름만 보고 어느 세션이 무슨 일을 하는지 안다.\n\n\
         - 일을 끝내는 답을 쓸 때, 이 세션이 지금 하는 일이 이름·범위와 많이 달라졌으면 답 맨 끝 줄에 아래 한 줄을 적는다. \
         화면에는 보이지 않고, 데몬이 이 줄을 읽어 이름을 바꾼다.\n  \
         `{TITLE_OPEN} 새 이름 | 범위 한 줄 {TITLE_CLOSE}`\n\
         - 이름은 15자 안쪽, 범위는 60자 안쪽으로 하는 일을 쓴다. 번호만 붙은 이름(「… 2」)이면 지금 하는 일로 짓는다.\n\
         - 이름이 하는 일과 맞으면 적지 않는다. 일 하나마다 바꾸지 말고 주제가 바뀌었을 때만 적는다. 한 번 적었으면 그 이름이 지금 이름이다.\n",
        name = me.name,
        role = if me.role.trim().is_empty() { "-" } else { me.role.trim() },
    )
}

/// 답에서 「새 이름」 줄을 떼어 낸다. (그 줄을 뺀 답, (이름, 범위))
pub fn take_title(text: &str) -> (String, Option<(String, String)>) {
    let mut title = None;
    let mut kept = Vec::new();
    for line in text.lines() {
        let t = line.trim();
        if let Some(inner) = t.strip_prefix(TITLE_OPEN).and_then(|r| r.strip_suffix(TITLE_CLOSE)) {
            let (name, role) = inner.split_once('|').unwrap_or((inner, ""));
            let name = name.trim().trim_matches(['「', '」', '"']).trim();
            if !name.is_empty() {
                title = Some((name.to_owned(), role.trim().to_owned()));
            }
            continue;
        }
        kept.push(line);
    }
    if title.is_none() {
        return (text.to_owned(), None);
    }
    (kept.join("\n").trim_end().to_owned(), title)
}

/// 기억 파일 안 사람용 요약의 시작 표시. 노트 화면(web memoryText.ts)이 이 사이를 먼저 보인다.
const SUMMARY_OPEN: &str = "<!-- 사람용 요약 -->";

/// 지침에 사람용 요약 규칙이 없는 세션에 붙이는 글.
const SUMMARY_RULES: &str = "\n## 기억 파일의 사람용 요약\n\n\
     - 기억 파일(자동 메모리·공용 기억)을 새로 쓰거나 고칠 때는 머리말 바로 아래에 `<!-- 사람용 요약 -->` 와 \
     `<!-- /사람용 요약 -->` 사이로 사람이 읽을 요약을 같이 적고 고친다.\n\
     - 해요체로 2~4줄, 줄마다 60자 안쪽, 핵심과 까닭만(경로·명령·해시·비밀값은 빼고). 노트 화면은 이것을 먼저 보이고 원본은 눌러서 본다.\n\
     - 고치는 기억에 요약이 아직 없으면 이번에 같이 적는다. 목차(MEMORY.md)에는 적지 않는다.\n";

/// 프로세스에 넘길 글을 만들어 파일로 쓰고 그 경로를 돌려준다.
///
/// 성격 글 뒤에 명단, 일을 넘기는 법, 매뉴얼 목록을 붙인다. 프로세스를 띄울 때마다 새로 만든다.
pub fn compose_prompt(
    data_dir: &Path,
    me: &MemberConfig,
    team: &[Member],
    manuals: &[ManualInfo],
    nh: Option<&Path>,
    reports: Option<&Path>,
) -> Result<PathBuf> {
    let mut text = read_persona(data_dir, &me.id);
    if text.trim().is_empty() {
        text = default_persona(me);
    }
    // 간단 버전: 세션끼리 일을 넘기지 않는다. 명단·넘기는 법은 넣지 않는다. 매뉴얼 목록은 넣는다(쌓인 절차를 꺼내 쓰게).
    text.push_str("\n\n---\n");
    text.push_str(&title_rules(me));
    text.push_str(&crate::progress::step_rules());
    text.push_str(&manual_rules(data_dir, team, manuals));
    text.push_str(&crate::drawer::layer_rules(data_dir, &me.cwd));
    text.push_str(&crate::drawer::also_read_rules(data_dir, &me.cwd, &me.also_read));
    text.push_str(&crate::shared_memory::rules(data_dir, &me.cwd, &me.also_read));
    // 사람용 요약 규칙은 11-26 에 세션 지침에 들어갔다. 그 전에 만든 세션의 지침 파일에는 없어서
    // 아무도 요약을 쓰지 않았다. 지침에 없으면 띄울 때마다 여기서 붙인다.
    if !text.contains(SUMMARY_OPEN) {
        text.push_str(SUMMARY_RULES);
    }

    if let Some(nh) = nh.filter(|_| false) {
        let nh = nh.display().to_string().replace('\\', "/");
        text.push_str(&format!(
            "\n## 일을 넘기는 법\n\n\
             기본은 혼자 처음부터 끝까지 하는 것이다. 넘기면 맥락이 빠지고 시간과 비용이 더 든다.\n\
             몇 분짜리 찾기나 읽기는 넘기지 말고 직접 한다. 아래에 해당할 때만 넘긴다.\n\n\
             - 서로 상관없는 업무가 둘 이상이라 동시에 해야 할 때\n\
             - 배포, DB 변경, 공유 브랜치처럼 되돌리기 어려운 일을 끝낸 뒤 다른 사람의 검증이 필요할 때\n\
             - 원인을 모르고 넓게 뒤져야 해서 조사만 따로 떼는 게 나을 때\n\
             - 가볍고 양이 많은 잡일\n\
             - 내 일이 아닌 일(개발 밖의 일 등)\n\n\
             넘길 때는 Bash 로 이 명령을 쓴다. 카드에는 목표, 범위 밖, 할 일, 검증 방법, 멈출 지점을 적는다.\n\n\
             ```bash\n\"{nh}\" assign <받을 사람 id> <<'CARD'\n목표: ...\n범위 밖: ...\n할 일: ...\n검증 방법: ...\n멈출 지점: ...\nCARD\n```\n\n\
             - 코드 저장소에서 따로 작업해야 하는 일이면 `assign <id> --repo <저장소 경로>` 로 넘긴다. 그 일만의 작업 폴더(worktree)를 새로 만들어 준다.\n\
             - 넘긴 뒤에는 기다리지 않는다. 넘겼다고 말하고 턴을 끝낸다. 결과는 나중에 메시지로 온다.\n\
             - 돌아온 결과는 그대로 믿지 않는다. 돌려 본 결과나 수치 같은 증거가 없으면 다시 시키거나 검증을 맡긴다.\n\
             - 지금 누가 무엇을 하는지는 `\"{nh}\" team` 으로 본다.\n\
             - 남이 맡긴 일을 받았으면, 결과를 마지막 답 하나로 정리한다(한 일, 확인한 방법과 결과, 확인하지 못한 것, 남은 일). 그 답이 맡긴 사람에게 그대로 간다.\n"
        ));
    }

    if let Some(reports) = reports {
        let reports = reports.display().to_string().replace('\\', "/");
        let manuals = crate::manuals::dir(data_dir).display().to_string().replace('\\', "/");
        text.push_str(&format!(
            "\n## 보고서\n\n\
             일을 끝냈을 때 결과가 아래에 해당하면 시키지 않아도 보고서로 남긴다.\n\n\
             - 화면(UI)을 고쳤다: 고치기 전·후 사진 한 편으로. 「화면 고친 일 보고」 매뉴얼이 있으면 그대로 따른다.\n\
             - 조사·비교·검수처럼 결과가 길어 대화 답 한 화면을 넘는다.\n\
             - 사용자가 정할 것이 둘 이상이다.\n\n\
             질문에 답하기, 한두 줄 고치기, 짧은 확인처럼 답 하나로 충분한 일에는 쓰지 않고 답에 적는다. 헷갈리면 쓰지 않는다.\n\
             사용자가 \"보고서로\"(또는 \"리포트로\") 라고 하면 어떤 일이든 쓰고, \"보고서 없이\"(또는 \"리포트 없이\") 라고 하면 그 일에는 쓰지 않는다.\n\n\
             보고서는 `{reports}/<연-월>/` 에 쓴다(예: `{reports}/2026-11/`). 다른 폴더에 쓰지 않는다.\n\n\
             - 보고서는 읽는 문서가 아니라 결과를 바로 보여 주는 한 장이다. 첫 화면에는 제목, 결론 한 줄, 결과물 하나(표·숫자·그림), \
             정할 것(있을 때만)만 두고 나머지는 그 아래에 쓴다. 쓸 것이 없는 칸은 만들지 않되, 확인 못 한 것이 있으면 반드시 적는다.\n\
             - 파일 이름: `<YYYYMMDD-HHMM>_<내 이름>_<제목>` + 확장자. 제목의 빈칸은 `-`.\n\
             - 글뿐이면 `.md`. 맨 위 머리말(`---` 사이)에 `제목:` `작성:` `날짜:` `요청:`(받은 요청 한 줄)을 적고, \
             결론(세 줄 이내) → 정할 것(추천 하나) → 확인한 것(근거) → 확인 못 한 것·추정 → 다음 할 일 순서로 쓴다.\n\
             - 표·숫자·그림·비교가 있으면 `.html`. 양식 `{manuals}/_도구/리포트/리포트-양식.html` 이 있으면 복사해서 글과 결과물만 바꾼다. \
             한 파일이면 `<연-월>/<이름>.html`, 그림·자료 파일이 여럿이면 \
             `<연-월>/<YYYYMMDD-HHMM>_<내 이름>_<제목>/index.html` 폴더로. `<title>` 에 제목, `<meta name=\"nh-author\" content=\"내 이름\">`, \
             `<meta name=\"nh-request\" content=\"요청 한 줄\">`, \
             `<meta name=\"nh-summary\" content=\"결론 한두 문장\">` 을 넣고, 사용자가 정할 것이 있으면 \
             `<meta name=\"nh-decide\" content=\"정할 것 한 줄\">` 도 넣는다(채팅의 보고서 카드에 그대로 보인다). \
             앱 안의 좁은 칸에서도 열리니 폭에 맞게 줄어들게 한다. 비밀값은 넣지 않는다.\n\
             - 보고서마다 종류를 적는다: `.html` 은 `<meta name=\"nh-kind\" content=\"확인용\">`, `.md` 는 머리말에 `종류: 확인용`. 값은 `확인용`·`참고용`·`이어 쓰기` 가운데 하나다. \
             확인용은 답을 받으면 쓸모가 다하는 것(시안, 고치기 전·후 사진, 고를 안을 보여 주는 것), 참고용은 나중에 다시 볼 것(조사, 비교, 점검, 기준이 되는 글), \
             이어 쓰기는 같은 파일을 앞으로도 계속 고쳐 갈 것(현황판, 진행 기록, 쌓아 가는 목록)이다. 헷갈리면 참고용. 이어 쓰는 보고서를 고칠 때는 새 파일을 만들지 않고 그 파일을 고친다.\n\
             - 내가 쓴 확인용 보고서는 사용자가 답해 그대로 반영을 끝냈거나 새 보고서가 대신하게 되면 `{reports}/_지운것/<연-월>/` 로 옮긴다(폴더로 된 것은 폴더째). \
             지금 화면의 최신 모습을 보여 주는 한 편은 남긴다. 참고용·이어 쓰는 보고서와 남이 쓴 보고서는 옮기지 않는다. 옮겼으면 답에 몇 편인지 한 줄로 적는다.\n\
             - 대화 답에는 결론 세 줄과 파일 경로만 적는다.\n"
        ));
    }

    let path = member_dir(data_dir, &me.id).join(PROMPT_FILE);
    std::fs::create_dir_all(member_dir(data_dir, &me.id))?;
    std::fs::write(&path, text).with_context(|| format!("{} 쓰기 실패", path.display()))?;
    Ok(path)
}

/// 매뉴얼 목록과 쓰는 법. 한 줄에 이름·설명·파일만 넣어 지침이 크게 늘지 않게 한다.
fn manual_rules(data_dir: &Path, team: &[Member], manuals: &[ManualInfo]) -> String {
    let dir = crate::manuals::dir(data_dir).display().to_string().replace('\\', "/");
    let mut text = String::from(
        "\n## 매뉴얼\n\n자주 하는 일의 정해진 절차다. 받은 일이 여기에 해당하면 먼저 그 파일을 읽고 그대로 따른다.\n\n",
    );
    if manuals.is_empty() {
        text.push_str("- (아직 없다)\n");
    }
    for manual in manuals {
        let owner = manual
            .owner
            .as_ref()
            .map(|id| team.iter().find(|m| &m.id == id).map_or(id.clone(), |m| m.name.clone()))
            .map_or(String::new(), |name| format!(" (담당: {name})"));
        text.push_str(&format!("- {}: {}{owner} — `{}`\n", manual.name, manual.description, manual.path.replace('\\', "/")));
    }
    text.push_str(&format!(
        "\n- 매뉴얼대로 했는데 틀렸거나 낡은 곳이 있으면 그 파일을 고치고, 답의 「근거」 에 고쳤다고 적는다.\n\
         - 사용자가 매뉴얼로 남기라고 하면 `{dir}/_template.md` 양식으로 `{dir}/<이름>.md` 에 실제로 한 순서대로 쓴다.\n\
         - 같은 종류의 일을 두 번째로 끝냈고 맞는 매뉴얼이 없으면, 매뉴얼로 남길지 「정할 것」 에 한 번만 묻는다. 거절하면 그 일로 다시 묻지 않는다.\n"
    ));
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 답에서_새_이름_줄을_뗀다() {
        let (text, title) = take_title("끝났습니다.\n\n<!-- nh-title: 캐릭터 문 삭제 | 캐릭터를 문에 끌어 지우기 -->\n");
        assert_eq!(text, "끝났습니다.");
        assert_eq!(title, Some(("캐릭터 문 삭제".to_owned(), "캐릭터를 문에 끌어 지우기".to_owned())));
        let (text, title) = take_title("  <!-- nh-title: 「로고」 -->");
        assert_eq!(text, "");
        assert_eq!(title, Some(("로고".to_owned(), String::new())));
        // 줄이 없거나 이름이 비었으면 답을 그대로 둔다.
        assert_eq!(take_title("그냥 답\n둘째 줄"), ("그냥 답\n둘째 줄".to_owned(), None));
        assert_eq!(take_title("a\n<!-- nh-title:  | x -->").1, None);
        // 코드 블록 안 설명처럼 한 줄 전체가 아니면 건드리지 않는다.
        assert_eq!(take_title("`<!-- nh-title: a | b -->` 처럼 적는다").1, None);
    }
    use nh_proto::{Approval, Look, MemberStatus};

    fn temp() -> PathBuf {
        std::env::temp_dir().join(format!("nh-roster-test-{}", uuid::Uuid::new_v4()))
    }

    fn member(data_dir: &Path, id: &str) -> MemberConfig {
        MemberConfig {
            id: id.into(),
            name: format!("이름-{id}"),
            role: "역할".into(),
            cwd: data_dir.join("workspace"),
            engine: Default::default(),
            model: Some("claude-x".into()),
            inherit_mcp: false,
            chrome: false,
            approval: Approval::Ask,
            also_read: Vec::new(),
            look: Some(Look {
                skin: "#f2c9a4".into(),
                hair: "#222222".into(),
                hair_style: "perm".into(),
                top: "#aa66cc".into(),
                bottom: "#333333".into(),
                shoes: "#111111".into(),
                long_sleeves: true,
                glasses: false,
                height: 0.5,
                props: Vec::new(),
                species: None,
            }),
            bubbles: [("thinking".to_owned(), "어디 보자".to_owned())].into(),
        }
    }

    #[test]
    fn 엔진이_없는_예전_설정은_claude_로_읽고_그대로_쓴다() {
        let dir = temp();
        let cfg = member(&dir, "alice");
        assert_eq!(cfg.engine, nh_proto::Engine::Claude);
        let body = toml::to_string(&cfg).unwrap();
        // 기본 엔진은 파일에 적지 않아서, 예전 member.toml 과 모양이 같다.
        assert!(!body.contains("engine"), "{body}");
        let back: MemberConfig = toml::from_str(&body).unwrap();
        assert_eq!(back, cfg);
    }

    #[test]
    fn 요약_규칙이_없는_예전_지침에는_띄울_때_붙인다() {
        let dir = temp();
        let me = member(&dir, "old");
        write_persona(&dir, "old", "# 예전 세션\n\n예전 지침이다.\n").unwrap();
        let text = std::fs::read_to_string(compose_prompt(&dir, &me, &[], &[], None, None).unwrap()).unwrap();
        assert_eq!(text.matches(SUMMARY_OPEN).count(), 1, "{text}");
        assert!(text.contains("## 기억 파일의 사람용 요약"));
        // 새 지침(규칙이 이미 들어 있음)에는 또 붙이지 않는다.
        let fresh = crate::router::session_persona(&me, None);
        write_persona(&dir, "old", &fresh).unwrap();
        let text = std::fs::read_to_string(compose_prompt(&dir, &me, &[], &[], None, None).unwrap()).unwrap();
        assert_eq!(text.matches(SUMMARY_OPEN).count(), 1, "{text}");
        assert!(!text.contains("## 기억 파일의 사람용 요약"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn 두_엔진에_같은_공통_기억_명령을_안내한다() {
        let dir = temp();
        let mut me = member(&dir, "common");
        for engine in [nh_proto::Engine::Claude, nh_proto::Engine::Codex] {
            me.engine = engine;
            let path = compose_prompt(&dir, &me, &[], &[], None, None).unwrap();
            let text = std::fs::read_to_string(path).unwrap();
            assert!(text.contains("## 엔진 공통 기억"));
            assert!(text.contains("memory --data-dir"));
            assert!(text.contains("include_candidates"));
        }
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn 아무도_없으면_비어_있다() {
        // 간단 버전: 세션은 「시키기」 로 생긴다. 팀장을 만들어 주지 않는다.
        let dir = temp();
        assert!(load(&dir, &[]).unwrap().is_empty());
        assert!(load(&dir, &[]).unwrap().is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn 저장한_것을_순서대로_읽는다() {
        let dir = temp();
        for id in ["b", "a", "c"] {
            save(&dir, &member(&dir, id)).unwrap();
        }
        // 순서 파일이 없으면 id 순.
        assert_eq!(load(&dir, &[]).unwrap().iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["a", "b", "c"]);
        // 순서에 없는 사람은 뒤에 붙고, 없는 id 는 무시한다.
        save_order(&dir, &["c".into(), "없음".into(), "a".into()]).unwrap();
        let loaded = load(&dir, &[]).unwrap();
        assert_eq!(loaded.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["c", "a", "b"]);
        // 내용이 그대로 돌아온다.
        assert_eq!(loaded[1], member(&dir, "a"));

        // 치우면 명부에서 빠지고, 폴더는 .trash 에 남는다.
        write_persona(&dir, "a", "소중한 글").unwrap();
        remove(&dir, "a").unwrap();
        assert_eq!(load(&dir, &[]).unwrap().iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["c", "b"]);
        let trashed: Vec<_> = std::fs::read_dir(members_dir(&dir).join(".trash")).unwrap().collect();
        assert_eq!(trashed.len(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn 예전_설정을_파일로_옮긴다() {
        let dir = temp();
        std::fs::create_dir_all(&dir).unwrap();
        let legacy = [member(&dir, "z"), member(&dir, "y")];
        std::fs::write(
            config::config_path(&dir),
            format!("port = 47999\n\n[[member]]\nid = \"z\"\nname = \"n\"\ncwd = '{}'\n", dir.join("workspace").display()),
        )
        .unwrap();
        let loaded = load(&dir, &legacy).unwrap();
        // 예전 목록의 순서가 그대로 순서가 된다.
        assert_eq!(loaded.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["z", "y"]);
        // config.toml 에서 구성원이 사라지고 다른 설정은 남는다.
        let config = config::load_or_create(&dir).unwrap();
        assert!(config.legacy_members.is_empty());
        assert_eq!(config.port, 47999);
        // 이미 옮긴 뒤에는 파일이 정본이라, 예전 목록을 다시 줘도 덮어쓰지 않는다.
        let mut changed = member(&dir, "z");
        changed.name = "바뀐 이름".into();
        save(&dir, &changed).unwrap();
        assert_eq!(load(&dir, &legacy).unwrap()[0].name, "바뀐 이름");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn 순서는_빠짐없이_한_번씩() {
        let current = ["a".to_owned(), "b".to_owned()];
        assert!(check_order(&current, &["b".into(), "a".into()]).is_ok());
        assert!(check_order(&current, &["a".into()]).is_err());
        assert!(check_order(&current, &["a".into(), "a".into()]).is_err());
        assert!(check_order(&current, &["a".into(), "c".into()]).is_err());
    }

    #[test]
    fn 세션_글에는_명단과_넘기기가_없다() {
        let dir = temp();
        let me = member(&dir, "bob");
        write_persona(&dir, "bob", "# 보배\n\n나는 보배다.").unwrap();
        let team = ["alice", "bob"].map(|id| Member {
            id: id.into(),
            name: format!("이름-{id}"),
            role: "역할".into(),
            cwd: String::new(),
            model: None,
            engine: Default::default(),
            model_choice: None,
            status: MemberStatus::Offline,
            context: None,
            approval: Approval::Auto,
            also_read: Vec::new(),
            look: None,
            bubbles: Default::default(),
            progress: None,
            queued: Vec::new(),
            unread: false,
            root: None,
        });
        let manuals = [ManualInfo {
            file: String::new(),
            name: "배포 후 검증".into(),
            description: "배포한 뒤 확인하는 절차".into(),
            owner: Some("alice".into()),
            path: "C:\\data\\manuals\\배포-후-검증.md".into(),
        }];
        let path = compose_prompt(&dir, &me, &team, &manuals, Some(Path::new("C:\\app\\nh.exe")), Some(Path::new("D:\\r"))).unwrap();
        let text = std::fs::read_to_string(path).unwrap();
        assert!(text.starts_with("# 보배"));
        // 간단 버전: 명단·넘기는 법은 넣지 않고, 매뉴얼 목록과 리포트 안내는 넣는다.
        assert!(!text.contains("assign"));
        assert!(text.contains("- 배포 후 검증: 배포한 뒤 확인하는 절차 (담당: 이름-alice)"));
        assert!(text.contains("C:/data/manuals/배포-후-검증.md"));
        assert!(text.contains("`D:/r/<연-월>/` 에 쓴다"));
        assert!(text.contains(".html"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
