//! 로컬 스킬 파일 목록. 발견한 파일만 읽으며 설치·활성화 상태를 추측하지 않는다.
use anyhow::{bail, Context, Result};
use nh_proto::{SkillInfo, SkillLocation};
use std::{collections::{BTreeMap, BTreeSet}, io::Read, path::{Path, PathBuf}};

const MAX_BYTES: u64 = 512 * 1024;
const MAX_SKILLS: usize = 2000;

// 고담비가 띄운 세션이 이 폴더의 스킬을 기본으로 읽는 엔진. 세션을 띄우는 인자(process.rs, codex_process.rs)에
// 맞춘 것이고, 각 CLI 를 그 인자로 실제로 띄워 잰 결과다(claude 2026-11-30 init 의 skills,
// codex-cli 0.162.1 skills/list). 재지 못한 조합은 표시하지 않는다.
const CLAUDE: &str = "claude";
const CODEX: &str = "codex";

#[derive(Clone)]
struct Root { path: PathBuf, source: String, depth: usize, used_by: &'static [&'static str] }

fn roots(cwds: &[String]) -> Vec<Root> {
    let mut out = Vec::new();
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from);
    let claude = crate::memory::claude_home();
    let codex = std::env::var_os("CODEX_HOME").filter(|s| !s.is_empty()).map(PathBuf::from)
        .or_else(|| home.as_ref().map(|h| h.join(".codex")));
    // 공용 폴더는 Codex 가 읽는다. Claude 는 읽지 않는다.
    if let Some(h) = &home { out.push(Root { path: h.join(".agents/skills"), source: "공용".into(), depth: 3, used_by: &[CODEX] }); }
    // Claude 세션은 `--setting-sources project` 로 떠서 사용자 폴더의 스킬과 플러그인을 읽지 않는다.
    for (dir, label, used_by) in [(claude, "Claude", &[][..]), (codex, "Codex", &[CODEX][..])] {
        if let Some(dir) = dir {
            out.push(Root { path: dir.join("skills"), source: label.into(), depth: 3, used_by });
            for kind in ["cache", "synced"] {
                out.push(Root { path: dir.join("plugins").join(kind), source: format!("{label} 플러그인 파일 · 활성 여부 미확인"), depth: 8, used_by: &[] });
            }
        }
    }
    let mut seen = BTreeSet::new();
    for cwd in cwds {
        for parent in Path::new(cwd).ancestors() {
            if home.as_deref() == Some(parent) || !seen.insert(parent.to_path_buf()) { continue; }
            for (kind, used_by) in [(".agents", &[CODEX][..]), (".claude", &[CLAUDE][..]), (".codex", &[CODEX][..])] {
                out.push(Root { path: parent.join(kind).join("skills"), source: format!("프로젝트 · {}", parent.display()), depth: 3, used_by });
            }
        }
    }
    out
}

fn text(path: &Path) -> Result<String> {
    let file = std::fs::File::open(path).context("스킬 파일을 열지 못했어요")?;
    if !file.metadata()?.is_file() { bail!("스킬 파일이 아니에요"); }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_BYTES { bail!("스킬 본문이 너무 커요(최대 512KB)"); }
    String::from_utf8(bytes).context("스킬 본문이 UTF-8 글이 아니에요")
}

// 스킬 머리말의 문자열과 접힌/여러 줄 설명만 읽는다. 실행 지침으로 해석하지 않는다.
fn field(doc: &str, key: &str) -> String {
    let mut lines = doc.trim_start_matches('\u{feff}').lines();
    if lines.next().map(str::trim) != Some("---") { return String::new(); }
    let lines: Vec<_> = lines.take_while(|l| l.trim() != "---").collect();
    for (i, line) in lines.iter().enumerate() {
        if line.starts_with(char::is_whitespace) { continue; }
        let Some((k, value)) = line.split_once(':') else { continue; };
        if k.trim() != key { continue; }
        let value = value.trim();
        if [">", ">-", ">+", "|", "|-", "|+"].contains(&value) || value.is_empty() {
            return lines[i+1..].iter().take_while(|l| l.trim().is_empty() || l.starts_with(char::is_whitespace))
                .map(|l| l.trim()).filter(|l| !l.is_empty()).collect::<Vec<_>>().join(" ");
        }
        return value.trim_matches(['\'', '"']).to_owned();
    }
    String::new()
}

fn scan(roots: &[Root]) -> (Vec<SkillInfo>, Vec<String>) {
    let mut found: BTreeMap<PathBuf, SkillInfo> = BTreeMap::new();
    let mut warnings = BTreeSet::new();
    for root in roots {
        let mut pending = vec![(root.path.clone(), root.depth)];
        let mut visited = BTreeSet::new();
        let mut walked = 0;
        while let Some((dir, depth)) = pending.pop() {
            walked += 1;
            if walked > 12000 || found.len() >= MAX_SKILLS {
                warnings.insert("스킬 탐색 상한에 도달했어요. 일부 파일은 빠질 수 있어요.".to_owned());
                break;
            }
            let Ok(real) = dir.canonicalize() else { continue; };
            if !visited.insert(real) { continue; }
            let path = dir.join("SKILL.md");
            if path.is_file() {
                if let Ok(real) = path.canonicalize() {
                    let location = SkillLocation { path: path.display().to_string(), source: root.source.clone() };
                    if let Some(skill) = found.get_mut(&real) {
                        if !skill.locations.contains(&location) { skill.locations.push(location); }
                        for engine in root.used_by { if !skill.used_by.iter().any(|e| e == engine) { skill.used_by.push((*engine).to_owned()); } }
                    } else {
                        match text(&real) {
                            Ok(doc) => {
                                let name = field(&doc, "name");
                                found.insert(real.clone(), SkillInfo {
                                    id: real.display().to_string(),
                                    name: if name.is_empty() { dir.file_name().unwrap_or_default().to_string_lossy().into_owned() } else { name },
                                    description: field(&doc, "description"), locations: vec![location],
                                    used_by: root.used_by.iter().map(|e| (*e).to_owned()).collect(), usage: None,
                                });
                            }
                            Err(_) => { warnings.insert(format!("읽지 못한 스킬: {}", path.display())); }
                        }
                    }
                }
                continue;
            }
            if depth == 0 { continue; }
            match std::fs::read_dir(&dir) {
                Ok(entries) => {
                    let mut dirs: Vec<_> = entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()).filter(|p| {
                        !matches!(p.file_name().and_then(|s| s.to_str()), Some("node_modules" | ".git" | "references" | "scripts" | "assets"))
                    }).collect();
                    dirs.sort();
                    pending.extend(dirs.into_iter().rev().map(|p| (p, depth - 1)));
                }
                Err(_) => { warnings.insert(format!("열지 못한 스킬 폴더: {}", dir.display())); }
            }
        }
    }
    let mut skills: Vec<_> = found.into_values().collect();
    skills.sort_by(|a,b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then(a.id.cmp(&b.id)));
    (skills, warnings.into_iter().collect())
}

pub fn list(cwds: &[String]) -> (Vec<SkillInfo>, Vec<String>) { scan(&roots(cwds)) }

pub fn read(cwds: &[String], id: &str) -> Result<String> {
    // 브라우저가 보낸 경로를 바로 열지 않는다. 지금 발견되는 파일에 속하는지 다시 확인한다.
    let (skills, _) = list(cwds);
    if !skills.iter().any(|s| s.id == id) { bail!("스킬을 찾지 못했어요. 목록을 새로 읽어 주세요."); }
    text(Path::new(id))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn 목록은_심링크를_합치고_여러줄_설명을_읽는다() {
        let base = std::env::temp_dir().join(format!("skills-{}", uuid::Uuid::new_v4()));
        let skills = base.join("skills");
        std::fs::create_dir_all(skills.join("sample")).unwrap();
        std::fs::write(skills.join("sample/SKILL.md"), "---\nname: sample\ndescription: >-\n  first line\n  second line\nmetadata:\n  version: 1\n---\n# Body").unwrap();
        #[cfg(unix)] {
            std::os::unix::fs::symlink(skills.join("sample"), skills.join("alias")).unwrap();
            std::os::unix::fs::symlink(&skills, skills.join("loop")).unwrap();
        }
        let (list, warnings) = scan(&[Root { path: skills, source: "test".into(), depth: 3, used_by: &[] }]);
        assert!(warnings.is_empty());
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].description, "first line second line");
        assert!(text(&base).is_err());
        std::fs::write(base.join("large.md"), vec![b'x'; MAX_BYTES as usize + 1]).unwrap();
        assert!(text(&base.join("large.md")).is_err());
        std::fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn 세션이_기본으로_읽는_엔진을_폴더마다_표시하고_같은_파일이면_합친다() {
        let base = std::env::temp_dir().join(format!("skills-used-{}", uuid::Uuid::new_v4()));
        for dir in ["agents/shared", "claude/only-file", "project/.claude/skills/proj"] {
            std::fs::create_dir_all(base.join(dir)).unwrap();
            std::fs::write(base.join(dir).join("SKILL.md"), format!("---\nname: {}\n---\n", dir.rsplit('/').next().unwrap())).unwrap();
        }
        // 사용자 Claude 폴더가 공용 폴더의 같은 스킬을 심링크로 가리켜도, 읽는 엔진은 공용 폴더 것만 붙는다.
        #[cfg(unix)] std::os::unix::fs::symlink(base.join("agents/shared"), base.join("claude/shared")).unwrap();
        let root = |dir: &str, used_by| Root { path: base.join(dir), source: dir.into(), depth: 3, used_by };
        let (list, _) = scan(&[root("claude", &[]), root("agents", &[CODEX]), root("project/.claude/skills", &[CLAUDE])]);
        let used = |name: &str| list.iter().find(|s| s.name == name).unwrap().used_by.clone();
        assert_eq!(used("shared"), ["codex"]);
        assert!(used("only-file").is_empty());
        assert_eq!(used("proj"), ["claude"]);
        std::fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn 실제_폴더_규칙은_세션을_띄우는_설정과_맞는다() {
        let roots = roots(&["/work/repo".to_owned()]);
        let used = |end: &str| roots.iter().find(|r| r.path.ends_with(end)).map(|r| r.used_by.to_vec());
        assert_eq!(used(".agents/skills"), Some(vec![CODEX]));
        assert_eq!(used("repo/.claude/skills"), Some(vec![CLAUDE]));
        assert_eq!(used("repo/.agents/skills"), Some(vec![CODEX]));
        assert!(roots.iter().filter(|r| r.source.contains("플러그인")).all(|r| r.used_by.is_empty()));
    }
    #[test]
    fn 머리말_없는_본문은_설명이_아니다() {
        assert_eq!(field("# Text\nname: hidden", "name"), "");
        assert_eq!(field("---\nname: 'quoted'\n---", "name"), "quoted");
    }
}
