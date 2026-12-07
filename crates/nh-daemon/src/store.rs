//! SQLite 저장소. 채팅 기록, 세션 이력, 구성원의 마지막 상태를 담는다.
//!
//! 화면에 보이는 채팅 기록의 정본은 Claude 의 트랜스크립트가 아니라 여기다.
//! 그래야 세션을 갈아 끼워도 대화가 한 줄로 이어진다.

use anyhow::{Context as _, Result};
use nh_proto::{ChatItem, ChatItemKind, ContextUsage, ToolResult};
use rusqlite::{Connection, OptionalExtension, params};
use std::{
    path::Path,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

pub struct Store {
    conn: Mutex<Connection>,
}

/// 재시작 뒤에도 보여 줄 구성원의 마지막 상태.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct MemberState {
    pub model: Option<String>,
    pub context: Option<ContextUsage>,
    /// 화면에서 고른 모델. `None` 은 고른 적 없음, 빈 문자열은 "기본 모델" 을 고른 것.
    pub model_choice: Option<String>,
    /// 끝낸 일을 사용자가 아직 보지 않았다.
    pub unread: bool,
}

impl MemberState {
    /// 다음 턴에 쓸 모델. 고른 적이 없으면 설정 파일의 값(`configured`)을 쓴다.
    pub fn effective_model(&self, configured: Option<&str>) -> Option<String> {
        match self.model_choice.as_deref() {
            None => configured.map(str::to_owned),
            Some("") => None,
            Some(chosen) => Some(chosen.to_owned()),
        }
    }
}

/// 「업무 #26「…」에 이어서 …」처럼 앞 업무에 이어서 시킨 글이면 그 업무 번호.
/// 첫 줄(앞 200자)에 「이어서」와 `#번호` 가 둘 다 있어야 한다. 업무 화면의 「이어서 시키기」가 이 꼴로 채운다.
pub fn follows_of(text: &str) -> Option<i64> {
    let first = text.trim_start().lines().next()?;
    let head: String = first.chars().take(200).collect();
    if !head.contains("이어서") {
        return None;
    }
    let at = head.find('#')?;
    let digits: String = head[at + 1..].chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok().filter(|&id: &i64| id > 0)
}

/// `follows` 칸을 처음 만들 때 한 번: 예전 업무 중 글로만 이어져 있던 것을 잇는다.
fn backfill_follows(conn: &Connection) -> Result<()> {
    let rows: Vec<(i64, String)> = conn
        .prepare("SELECT id, text FROM tasks WHERE origin = 'user' AND follows IS NULL")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (id, text) in rows {
        let Some(target) = follows_of(&text).filter(|&t| t < id) else { continue };
        let exists = conn.prepare("SELECT 1 FROM tasks WHERE id = ?1")?.exists(params![target])?;
        if exists {
            conn.execute("UPDATE tasks SET follows = ?2 WHERE id = ?1", params![id, target])?;
        }
    }
    Ok(())
}

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let conn = Connection::open(path).with_context(|| format!("DB 열기 실패: {}", path.display()))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Self::init(conn)
    }

    #[cfg(test)]
    pub fn in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Self> {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS items (
                 id          INTEGER PRIMARY KEY AUTOINCREMENT,
                 member_id   TEXT    NOT NULL,
                 ts_ms       INTEGER NOT NULL,
                 kind_json   TEXT    NOT NULL,
                 tool_use_id TEXT
             );
             CREATE INDEX IF NOT EXISTS items_member ON items (member_id, id);
             CREATE INDEX IF NOT EXISTS items_tool ON items (tool_use_id) WHERE tool_use_id IS NOT NULL;

             CREATE TABLE IF NOT EXISTS sessions (
                 id         INTEGER PRIMARY KEY AUTOINCREMENT,
                 member_id  TEXT    NOT NULL,
                 session_id TEXT    NOT NULL,
                 started_ms INTEGER NOT NULL,
                 ended_ms   INTEGER,
                 end_reason TEXT
             );
             CREATE INDEX IF NOT EXISTS sessions_member ON sessions (member_id, id);

             CREATE TABLE IF NOT EXISTS member_state (
                 member_id      TEXT PRIMARY KEY,
                 model          TEXT,
                 context_used   INTEGER,
                 context_window INTEGER
             );

             CREATE TABLE IF NOT EXISTS tasks (
                 id          INTEGER PRIMARY KEY AUTOINCREMENT,
                 from_member TEXT,
                 to_member   TEXT    NOT NULL,
                 text        TEXT    NOT NULL,
                 worktree    TEXT,
                 status      TEXT    NOT NULL,
                 result      TEXT,
                 created_ms  INTEGER NOT NULL,
                 ended_ms    INTEGER
             );

             CREATE TABLE IF NOT EXISTS usage (
                 id         INTEGER PRIMARY KEY AUTOINCREMENT,
                 member_id  TEXT    NOT NULL,
                 ts_ms      INTEGER NOT NULL,
                 task_id    INTEGER,
                 cost_usd   REAL    NOT NULL DEFAULT 0,
                 tokens_in  INTEGER NOT NULL DEFAULT 0,
                 tokens_out INTEGER NOT NULL DEFAULT 0,
                 work_ms    INTEGER NOT NULL DEFAULT 0
             );
             CREATE INDEX IF NOT EXISTS usage_ts ON usage (ts_ms);

             CREATE TABLE IF NOT EXISTS schedules (
                 id          INTEGER PRIMARY KEY AUTOINCREMENT,
                 member_id   TEXT    NOT NULL,
                 text        TEXT    NOT NULL,
                 time        TEXT    NOT NULL,
                 weekdays    TEXT    NOT NULL DEFAULT '',
                 once        TEXT,
                 enabled     INTEGER NOT NULL DEFAULT 1,
                 last_run_ms INTEGER,
                 created_ms  INTEGER NOT NULL
             );",
        )?;
        // 먼저 만들어진 DB 에는 없는 열을 채운다.
        let has_choice = conn
            .prepare("SELECT 1 FROM pragma_table_info('member_state') WHERE name = 'model_choice'")?
            .exists([])?;
        if !has_choice {
            conn.execute("ALTER TABLE member_state ADD COLUMN model_choice TEXT", [])?;
        }
        let has_unread = conn
            .prepare("SELECT 1 FROM pragma_table_info('member_state') WHERE name = 'unread'")?
            .exists([])?;
        if !has_unread {
            conn.execute("ALTER TABLE member_state ADD COLUMN unread INTEGER NOT NULL DEFAULT 0", [])?;
        }
        for (column, definition) in
            [
                ("origin", "TEXT NOT NULL DEFAULT 'handoff'"),
                ("parent", "INTEGER"),
                ("tools", "INTEGER NOT NULL DEFAULT 0"),
                ("deleted", "INTEGER NOT NULL DEFAULT 0"),
                ("deleted_ms", "INTEGER"),
                ("cost_usd", "REAL NOT NULL DEFAULT 0"),
                ("tokens_in", "INTEGER NOT NULL DEFAULT 0"),
                ("tokens_out", "INTEGER NOT NULL DEFAULT 0"),
                ("work_ms", "INTEGER NOT NULL DEFAULT 0"),
                ("follows", "INTEGER"),
                // 세션이 처음 어림한 이 업무 전체의 일하는 시간(초). 끝난 뒤 work_ms 와 견준다.
                ("est_secs", "INTEGER"),
            ]
        {
            let has = conn
                .prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name = ?1")?
                .exists(params![column])?;
            if !has {
                conn.execute(&format!("ALTER TABLE tasks ADD COLUMN {column} {definition}"), [])?;
                if column == "follows" {
                    backfill_follows(&conn)?;
                }
            }
        }
        Ok(Self { conn: Mutex::new(conn) })
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        // 잠금을 쥔 채 패닉한 스레드가 있어도 연결 자체는 쓸 수 있다.
        self.conn.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn insert_item(&self, member_id: &str, kind: ChatItemKind) -> Result<ChatItem> {
        let ts_ms = now_ms();
        let tool_use_id = match &kind {
            ChatItemKind::ToolCall { tool_use_id, .. } => Some(tool_use_id.clone()),
            _ => None,
        };
        let conn = self.conn();
        conn.execute(
            "INSERT INTO items (member_id, ts_ms, kind_json, tool_use_id) VALUES (?1, ?2, ?3, ?4)",
            params![member_id, ts_ms, serde_json::to_string(&kind)?, tool_use_id],
        )?;
        Ok(ChatItem { id: conn.last_insert_rowid(), member_id: member_id.to_owned(), ts_ms, kind })
    }

    /// 툴 호출 항목에 결과를 채운다. 짝이 되는 항목이 없으면 `None`.
    pub fn set_tool_result(
        &self,
        member_id: &str,
        tool_use_id: &str,
        result: ToolResult,
    ) -> Result<Option<ChatItem>> {
        let conn = self.conn();
        let row = conn
            .query_row(
                "SELECT id, ts_ms, kind_json FROM items
                 WHERE member_id = ?1 AND tool_use_id = ?2 ORDER BY id DESC LIMIT 1",
                params![member_id, tool_use_id],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?, row.get::<_, String>(2)?)),
            )
            .optional()?;
        let Some((id, ts_ms, kind_json)) = row else { return Ok(None) };
        let mut kind: ChatItemKind = serde_json::from_str(&kind_json)?;
        let ChatItemKind::ToolCall { result: slot, .. } = &mut kind else { return Ok(None) };
        *slot = Some(result);
        conn.execute(
            "UPDATE items SET kind_json = ?1 WHERE id = ?2",
            params![serde_json::to_string(&kind)?, id],
        )?;
        Ok(Some(ChatItem { id, member_id: member_id.to_owned(), ts_ms, kind }))
    }

    /// 최근 `limit` 개를 오래된 것부터 돌려준다.
    pub fn recent_items(&self, member_id: &str, limit: u32) -> Result<Vec<ChatItem>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT id, ts_ms, kind_json FROM items WHERE member_id = ?1 ORDER BY id DESC LIMIT ?2",
        )?;
        let mut items = stmt
            .query_map(params![member_id, limit], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?, row.get::<_, String>(2)?))
            })?
            .map(|row| {
                let (id, ts_ms, kind_json) = row?;
                Ok(ChatItem {
                    id,
                    member_id: member_id.to_owned(),
                    ts_ms,
                    kind: serde_json::from_str(&kind_json)?,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        items.reverse();
        Ok(items)
    }

    /// 지금 현지 시각 `YYYY-MM-DD_HHMMSS`(받은 파일 이름에 쓴다).
    pub fn local_stamp(&self) -> Result<String> {
        Ok(self.conn().query_row("SELECT strftime('%Y-%m-%d_%H%M%S', 'now', 'localtime')", [], |row| row.get(0))?)
    }

    /// 결과를 받지 못한 채 남은 툴 호출을 실패로 닫는다. 데몬이 뜰 때 한 번 부른다.
    /// 닫은 개수를 돌려준다.
    pub fn close_dangling_tool_calls(&self, reason: &str) -> Result<usize> {
        let conn = self.conn();
        let dangling: Vec<(i64, String)> = {
            let mut stmt =
                conn.prepare("SELECT id, kind_json FROM items WHERE tool_use_id IS NOT NULL")?;
            stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<_>>()?
        };
        let mut closed = 0;
        for (id, kind_json) in dangling {
            let mut kind: ChatItemKind = serde_json::from_str(&kind_json)?;
            if let ChatItemKind::ToolCall { result: slot @ None, .. } = &mut kind {
                *slot = Some(ToolResult { is_error: true, text: reason.to_owned(), truncated: false });
                conn.execute(
                    "UPDATE items SET kind_json = ?1 WHERE id = ?2",
                    params![serde_json::to_string(&kind)?, id],
                )?;
                closed += 1;
            }
        }
        Ok(closed)
    }

    /// 구성원이 지금 쓰고 있는(닫히지 않은) 세션.
    pub fn current_session(&self, member_id: &str) -> Result<Option<String>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT session_id FROM sessions
                 WHERE member_id = ?1 AND ended_ms IS NULL ORDER BY id DESC LIMIT 1",
                params![member_id],
                |row| row.get(0),
            )
            .optional()?)
    }

    /// 새 세션을 기록한다. 열려 있던 세션은 `previous_end_reason` 으로 닫는다.
    pub fn start_session(&self, member_id: &str, session_id: &str, previous_end_reason: &str) -> Result<()> {
        let now = now_ms();
        let conn = self.conn();
        conn.execute(
            "UPDATE sessions SET ended_ms = ?1, end_reason = ?2 WHERE member_id = ?3 AND ended_ms IS NULL",
            params![now, previous_end_reason, member_id],
        )?;
        conn.execute(
            "INSERT INTO sessions (member_id, session_id, started_ms) VALUES (?1, ?2, ?3)",
            params![member_id, session_id, now],
        )?;
        Ok(())
    }

    pub fn end_session(&self, member_id: &str, reason: &str) -> Result<()> {
        self.conn().execute(
            "UPDATE sessions SET ended_ms = ?1, end_reason = ?2 WHERE member_id = ?3 AND ended_ms IS NULL",
            params![now_ms(), reason, member_id],
        )?;
        Ok(())
    }

    /// 닫아 둔 세션을 다시 연다(합치기를 되돌릴 때). 그 구성원의 가장 최근 세션이 `session_id` 이고 열린 세션이 없을 때만.
    /// 열었으면 참. 다시 띄운 구성원이 [`Store::current_session`] 으로 이 세션을 이어받는다.
    pub fn reopen_session(&self, member_id: &str, session_id: &str) -> Result<bool> {
        let changed = self.conn().execute(
            "UPDATE sessions SET ended_ms = NULL, end_reason = NULL
             WHERE id = (SELECT id FROM sessions WHERE member_id = ?1 ORDER BY id DESC LIMIT 1)
               AND session_id = ?2 AND ended_ms IS NOT NULL",
            params![member_id, session_id],
        )?;
        Ok(changed > 0)
    }

    /// 이 id 로 남은 기록(대화·세션)이 하나라도 있는가. 지운 구성원의 id 를 새 구성원에게 다시 주지 않으려고 본다.
    pub fn member_id_used(&self, member_id: &str) -> Result<bool> {
        Ok(self.conn().query_row(
            "SELECT EXISTS (SELECT 1 FROM items WHERE member_id = ?1)
                 OR EXISTS (SELECT 1 FROM sessions WHERE member_id = ?1)",
            params![member_id],
            |row| row.get(0),
        )?)
    }

    /// 업무를 기록하고 번호를 돌려준다. `from` 이 없으면 사용자가 맡긴 것이다.
    /// `origin` 은 `user`(대화로 시킨 일)나 `handoff`(넘긴 일), `parent` 는 이 일을 낳은 업무다.
    pub fn create_task(&self, from: Option<&str>, to: &str, text: &str, origin: &str, parent: Option<i64>) -> Result<i64> {
        let conn = self.conn();
        conn.execute(
            "INSERT INTO tasks (from_member, to_member, text, status, created_ms, origin, parent) \
             VALUES (?1, ?2, ?3, 'open', ?4, ?5, ?6)",
            params![from, to, text, now_ms(), origin, parent],
        )?;
        Ok(conn.last_insert_rowid())
    }

    /// 직접 시킨 일의 글이 앞 업무에 이어서 시킨 것이면 그 업무와 잇는다. 이은 업무 번호를 돌려준다.
    /// 앞 업무는 있어야 하고 이 일보다 먼저 생긴 것이어야 한다.
    pub fn link_follow(&self, task_id: i64, text: &str) -> Result<Option<i64>> {
        let Some(target) = follows_of(text).filter(|&id| id < task_id) else {
            return Ok(None);
        };
        let conn = self.conn();
        let exists = conn.prepare("SELECT 1 FROM tasks WHERE id = ?1")?.exists(params![target])?;
        if !exists {
            return Ok(None);
        }
        conn.execute("UPDATE tasks SET follows = ?2 WHERE id = ?1", params![task_id, target])?;
        Ok(Some(target))
    }

    /// 이 구성원에게 대화로 시킨 일 가운데 `before` 바로 앞의 것(지운 것은 빼고).
    pub fn previous_user_task(&self, member_id: &str, before: i64) -> Result<Option<i64>> {
        let conn = self.conn();
        Ok(conn
            .query_row(
                "SELECT id FROM tasks WHERE to_member = ?1 AND origin = 'user' AND deleted = 0 AND id < ?2 ORDER BY id DESC LIMIT 1",
                params![member_id, before],
                |row| row.get(0),
            )
            .optional()?)
    }

    /// 앞 업무와의 이음을 바꾼다. `None` 이면 떼어서 새 흐름의 시작으로 만든다.
    pub fn set_follows(&self, task_id: i64, follows: Option<i64>) -> Result<()> {
        let changed = self.conn().execute("UPDATE tasks SET follows = ?2 WHERE id = ?1", params![task_id, follows])?;
        if changed == 0 {
            anyhow::bail!("업무 #{task_id} 를 찾을 수 없어요");
        }
        Ok(())
    }

    fn task_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<nh_proto::TaskInfo> {
        Ok(nh_proto::TaskInfo {
            id: row.get(0)?,
            from: row.get(1)?,
            to: row.get(2)?,
            text: row.get(3)?,
            status: row.get(4)?,
            result: row.get(5)?,
            worktree: row.get(6)?,
            origin: row.get(7)?,
            parent: row.get(8)?,
            tools: row.get(9)?,
            created_ms: row.get(10)?,
            ended_ms: row.get(11)?,
            cost_usd: row.get(12)?,
            tokens_in: row.get::<_, i64>(13)?.max(0) as u64,
            tokens_out: row.get::<_, i64>(14)?.max(0) as u64,
            work_ms: row.get::<_, i64>(15)?.max(0) as u64,
            follows: row.get(16)?,
        })
    }

    const TASK_COLUMNS: &'static str =
        "id, from_member, to_member, text, status, result, worktree, origin, parent, tools, created_ms, ended_ms, cost_usd, tokens_in, tokens_out, work_ms, follows";

    pub fn task_info(&self, task_id: i64) -> Result<Option<nh_proto::TaskInfo>> {
        use rusqlite::OptionalExtension as _;
        Ok(self
            .conn()
            .query_row(
                &format!("SELECT {} FROM tasks WHERE id = ?1", Self::TASK_COLUMNS),
                params![task_id],
                Self::task_from_row,
            )
            .optional()?)
    }

    /// 세션이 처음 어림한 일하는 시간(초)을 업무에 적는다. 이미 적혀 있으면 두지 않는다(첫 어림만 남긴다).
    pub fn set_task_estimate(&self, task_id: i64, secs: u32) -> Result<()> {
        self.conn().execute("UPDATE tasks SET est_secs = ?2 WHERE id = ?1 AND est_secs IS NULL", params![task_id, secs])?;
        Ok(())
    }

    /// 최근 업무를 새것부터 `limit` 개.
    pub fn recent_tasks(&self, limit: u32) -> Result<Vec<nh_proto::TaskInfo>> {
        let conn = self.conn();
        let mut statement =
            conn.prepare(&format!("SELECT {} FROM tasks WHERE deleted = 0 ORDER BY id DESC LIMIT ?1", Self::TASK_COLUMNS))?;
        let rows = statement.query_map(params![limit], Self::task_from_row)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// 이 업무에서 넘긴 일 가운데 아직 끝나지 않은 것의 수.
    /// 업무와 그 업무에서 넘긴 일(자손 전부)을 지운 것으로 표시하고 번호를 돌려준다.
    /// 행은 남겨 둔다(되살릴 수 있게, 그리고 돌아오는 결과가 엉뚱한 곳에 붙지 않게). 하는 중인 일이 섞여 있으면 거절한다.
    pub fn delete_task(&self, task_id: i64) -> Result<Vec<i64>> {
        let conn = self.conn();
        let mut statement = conn.prepare(
            "WITH RECURSIVE tree(id) AS (SELECT id FROM tasks WHERE id = ?1 UNION SELECT t.id FROM tasks t JOIN tree ON t.parent = tree.id)              SELECT tasks.id, tasks.status FROM tasks JOIN tree ON tasks.id = tree.id",
        )?;
        let rows = statement
            .query_map(params![task_id], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if rows.is_empty() {
            anyhow::bail!("업무 #{task_id} 를 찾을 수 없어요");
        }
        if let Some((open, _)) = rows.iter().find(|(_, status)| status == "open") {
            anyhow::bail!("업무 #{open} 이 아직 하는 중이라 지울 수 없어요. 끝난 뒤에 지워 주세요");
        }
        let now = now_ms();
        for (id, _) in &rows {
            conn.execute("UPDATE tasks SET deleted = 1, deleted_ms = ?2 WHERE id = ?1 AND deleted = 0", params![id, now])?;
        }
        Ok(rows.into_iter().map(|(id, _)| id).collect())
    }

    /// `since_ms` 뒤에 지운 업무 가운데 맨 위의 것(원래 일이 지워지지 않았거나 없는 것)만, 최근에 지운 것부터.
    pub fn deleted_tasks(&self, since_ms: i64) -> Result<Vec<nh_proto::DeletedTask>> {
        let conn = self.conn();
        let columns = Self::TASK_COLUMNS.split(',').map(|c| format!("t.{}", c.trim())).collect::<Vec<_>>().join(", ");
        let mut statement = conn.prepare(&format!(
            "SELECT {columns}, t.deleted_ms FROM tasks t LEFT JOIN tasks p ON p.id = t.parent \
             WHERE t.deleted = 1 AND COALESCE(t.deleted_ms, 0) >= ?1 AND (p.id IS NULL OR p.deleted = 0) \
             ORDER BY t.deleted_ms DESC, t.id DESC LIMIT 300"
        ))?;
        let rows = statement
            .query_map(params![since_ms], |row| Ok((Self::task_from_row(row)?, row.get::<_, Option<i64>>(Self::TASK_COLUMNS.split(',').count())?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(statement);
        let mut out = Vec::with_capacity(rows.len());
        for (task, deleted_ms) in rows {
            let count: i64 = conn.query_row(
                "WITH RECURSIVE tree(id) AS (SELECT ?1 UNION SELECT t.id FROM tasks t JOIN tree ON t.parent = tree.id) \
                 SELECT COUNT(*) FROM tree",
                params![task.id],
                |row| row.get(0),
            )?;
            out.push(nh_proto::DeletedTask { task, deleted_ms: deleted_ms.unwrap_or(0), count: count as u32 });
        }
        Ok(out)
    }

    /// 지운 업무를 그 업무에서 넘긴 일까지 되살리고 번호를 돌려준다.
    pub fn restore_task(&self, task_id: i64) -> Result<Vec<i64>> {
        let conn = self.conn();
        let mut statement = conn.prepare(
            "WITH RECURSIVE tree(id) AS (SELECT id FROM tasks WHERE id = ?1 UNION SELECT t.id FROM tasks t JOIN tree ON t.parent = tree.id) \
             SELECT tasks.id FROM tasks JOIN tree ON tasks.id = tree.id WHERE tasks.deleted = 1",
        )?;
        let ids = statement.query_map(params![task_id], |row| row.get::<_, i64>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        drop(statement);
        if ids.is_empty() {
            anyhow::bail!("업무 #{task_id} 는 휴지통에 없어요");
        }
        for id in &ids {
            conn.execute("UPDATE tasks SET deleted = 0, deleted_ms = NULL WHERE id = ?1", params![id])?;
        }
        Ok(ids)
    }

    /// 턴 하나에 든 양을 남긴다. `task` 가 있으면 그 업무의 합에도 더한다.
    pub fn record_turn(
        &self,
        member_id: &str,
        task: Option<i64>,
        cost_usd: f64,
        tokens_in: u64,
        tokens_out: u64,
        work_ms: u64,
    ) -> Result<()> {
        let conn = self.conn();
        conn.execute(
            "INSERT INTO usage (member_id, ts_ms, task_id, cost_usd, tokens_in, tokens_out, work_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![member_id, now_ms(), task, cost_usd, tokens_in as i64, tokens_out as i64, work_ms as i64],
        )?;
        if let Some(task_id) = task {
            conn.execute(
                "UPDATE tasks SET cost_usd = cost_usd + ?1, tokens_in = tokens_in + ?2, tokens_out = tokens_out + ?3, \
                 work_ms = work_ms + ?4 WHERE id = ?5",
                params![cost_usd, tokens_in as i64, tokens_out as i64, work_ms as i64, task_id],
            )?;
        }
        Ok(())
    }

    /// 최근 `days` 일(오늘 포함)의 사용량을 날짜·구성원별로. 날짜는 이 PC 의 현지 날짜다.
    pub fn usage_days(&self, days: u32) -> Result<Vec<nh_proto::UsageDay>> {
        let days = days.clamp(1, 92);
        let conn = self.conn();
        let mut statement = conn.prepare(
            "SELECT date(ts_ms / 1000, 'unixepoch', 'localtime') AS day, member_id, COUNT(*), SUM(cost_usd), \
             SUM(tokens_in), SUM(tokens_out), SUM(work_ms) \
             FROM usage WHERE ts_ms >= ?1 GROUP BY day, member_id ORDER BY day, member_id",
        )?;
        // 오늘 0시(현지)에서 days-1 일 앞.
        let offset = Self::offset_of(&conn)?;
        let local_day = (now_ms() / 1000 + offset).div_euclid(86_400);
        let since = ((local_day - i64::from(days) + 1) * 86_400 - offset) * 1000;
        let rows = statement.query_map(params![since], |row| {
            Ok(nh_proto::UsageDay {
                day: row.get(0)?,
                member_id: row.get(1)?,
                turns: row.get::<_, i64>(2)? as u32,
                cost_usd: row.get(3)?,
                tokens_in: row.get::<_, i64>(4)?.max(0) as u64,
                tokens_out: row.get::<_, i64>(5)?.max(0) as u64,
                work_ms: row.get::<_, i64>(6)?.max(0) as u64,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    fn offset_of(conn: &Connection) -> Result<i64> {
        Ok(conn.query_row(
            "SELECT CAST(ROUND((julianday('now', 'localtime') - julianday('now')) * 86400) AS INTEGER)",
            [],
            |row| row.get(0),
        )?)
    }

    /// 이 PC 의 현지 시각이 UTC 보다 몇 초 앞서는지(한국이면 32400).
    pub fn local_offset_secs(&self) -> Result<i64> {
        Self::offset_of(&self.conn())
    }

    fn schedule_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<(nh_proto::Schedule, i64)> {
        let weekdays: String = row.get(4)?;
        Ok((
            nh_proto::Schedule {
                id: row.get(0)?,
                member_id: row.get(1)?,
                text: row.get(2)?,
                time: row.get(3)?,
                weekdays: weekdays.split(',').filter_map(|d| d.trim().parse().ok()).collect(),
                once: row.get(5)?,
                enabled: row.get::<_, i64>(6)? != 0,
                last_run_ms: row.get(7)?,
                next_run_ms: None,
            },
            row.get(8)?,
        ))
    }

    /// 예약 업무 전부와 각각 만든 시각.
    pub fn schedules(&self) -> Result<Vec<(nh_proto::Schedule, i64)>> {
        let conn = self.conn();
        let mut statement = conn.prepare(
            "SELECT id, member_id, text, time, weekdays, once, enabled, last_run_ms, created_ms FROM schedules ORDER BY time, id",
        )?;
        let rows = statement.query_map([], Self::schedule_from_row)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// 예약 업무를 만들거나 고치고 번호를 돌려준다. 고치면 마지막 실행 시각을 지금으로 당긴다
    /// (이미 지난 오늘 시각으로 바꿔도 바로 보내지 않게).
    pub fn save_schedule(&self, edit: &nh_proto::ScheduleEdit) -> Result<i64> {
        let weekdays = edit.weekdays.iter().map(u8::to_string).collect::<Vec<_>>().join(",");
        let conn = self.conn();
        let now = now_ms();
        match edit.id {
            Some(id) => {
                let changed = conn.execute(
                    "UPDATE schedules SET member_id = ?1, text = ?2, time = ?3, weekdays = ?4, once = ?5, enabled = ?6, \
                     last_run_ms = MAX(COALESCE(last_run_ms, 0), ?7) WHERE id = ?8",
                    params![edit.member_id, edit.text, edit.time, weekdays, edit.once, edit.enabled as i64, now, id],
                )?;
                if changed == 0 {
                    anyhow::bail!("예약 #{id} 를 찾을 수 없어요");
                }
                Ok(id)
            }
            None => {
                conn.execute(
                    "INSERT INTO schedules (member_id, text, time, weekdays, once, enabled, created_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![edit.member_id, edit.text, edit.time, weekdays, edit.once, edit.enabled as i64, now],
                )?;
                Ok(conn.last_insert_rowid())
            }
        }
    }

    /// `from` 에 걸린 예약을 모두 `into` 로 옮기고 옮긴 개수를 돌려준다(세션을 합칠 때).
    pub fn move_schedules(&self, from: &str, into: &str) -> Result<usize> {
        Ok(self.conn().execute("UPDATE schedules SET member_id = ?1 WHERE member_id = ?2", params![into, from])?)
    }

    /// 이 구성원에 걸린 예약 번호들.
    pub fn schedule_ids_of(&self, member_id: &str) -> Result<Vec<i64>> {
        let conn = self.conn();
        let mut statement = conn.prepare("SELECT id FROM schedules WHERE member_id = ?1 ORDER BY id")?;
        let rows = statement.query_map(params![member_id], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// 합칠 때 `holder` 로 옮겼던 예약(`ids`)을 `back` 으로 되돌리고 되돌린 개수를 돌려준다.
    /// 그 사이 다른 세션으로 옮겼거나 지운 예약은 건드리지 않는다.
    pub fn return_schedules(&self, ids: &[i64], holder: &str, back: &str) -> Result<usize> {
        let conn = self.conn();
        let mut moved = 0;
        for id in ids {
            moved += conn.execute(
                "UPDATE schedules SET member_id = ?1 WHERE id = ?2 AND member_id = ?3",
                params![back, id, holder],
            )?;
        }
        Ok(moved)
    }

    pub fn remove_schedule(&self, id: i64) -> Result<()> {
        if self.conn().execute("DELETE FROM schedules WHERE id = ?1", params![id])? == 0 {
            anyhow::bail!("예약 #{id} 를 찾을 수 없어요");
        }
        Ok(())
    }

    /// 예약을 보냈다고 적는다. `disable` 이면 끈다(한 번만 하는 예약).
    pub fn mark_schedule_run(&self, id: i64, at_ms: i64, disable: bool) -> Result<()> {
        self.conn().execute(
            "UPDATE schedules SET last_run_ms = ?1, enabled = CASE WHEN ?2 THEN 0 ELSE enabled END WHERE id = ?3",
            params![at_ms, disable, id],
        )?;
        Ok(())
    }

    pub fn open_children(&self, task_id: i64) -> Result<i64> {
        Ok(self.conn().query_row(
            "SELECT COUNT(*) FROM tasks WHERE parent = ?1 AND status = 'open'",
            params![task_id],
            |row| row.get(0),
        )?)
    }

    /// 끝내지 않은 채로 리포트만 바꾼다(넘긴 일의 결과를 기다리는 동안의 중간 보고).
    pub fn set_task_result(&self, task_id: i64, result: &str) -> Result<()> {
        self.conn().execute("UPDATE tasks SET result = ?1 WHERE id = ?2", params![result, task_id])?;
        Ok(())
    }

    pub fn add_task_tools(&self, task_id: i64, count: u32) -> Result<()> {
        self.conn().execute("UPDATE tasks SET tools = tools + ?1 WHERE id = ?2", params![count, task_id])?;
        Ok(())
    }

    /// 남은 시간 어림에 쓸 지난 업무들의 `[일한 초, 툴 수]`(끝까지 잘 끝낸 것만, 최근 것부터).
    /// 이 구성원의 것을 `own` 개까지 먼저 담고, 모자라면 다른 구성원의 것으로 `total` 개까지 채운다.
    pub fn eta_history(&self, member_id: &str, own: u32, total: u32) -> Result<Vec<[u32; 2]>> {
        let conn = self.conn();
        let pick = |sql: &str, limit: u32| -> Result<Vec<[u32; 2]>> {
            let mut stmt = conn.prepare(sql)?;
            let rows = stmt.query_map(params![member_id, limit], |row| {
                let secs = (row.get::<_, i64>(0)?.max(0) / 1000).min(u32::MAX as i64) as u32;
                Ok([secs.max(1), row.get::<_, i64>(1)?.clamp(0, u32::MAX as i64) as u32])
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        };
        const DONE: &str = "status = 'done' AND deleted = 0 AND work_ms > 0";
        let mut out = pick(
            &format!("SELECT work_ms, tools FROM tasks WHERE {DONE} AND to_member = ?1 ORDER BY id DESC LIMIT ?2"),
            own,
        )?;
        let rest = total.saturating_sub(out.len() as u32);
        if rest > 0 {
            out.extend(pick(
                &format!("SELECT work_ms, tools FROM tasks WHERE {DONE} AND to_member <> ?1 ORDER BY id DESC LIMIT ?2"),
                rest,
            )?);
        }
        Ok(out)
    }

    pub fn set_task_worktree(&self, task_id: i64, worktree: &str) -> Result<()> {
        self.conn().execute("UPDATE tasks SET worktree = ?1 WHERE id = ?2", params![worktree, task_id])?;
        Ok(())
    }

    /// 지금까지 넘긴 일에 만들어 준 worktree 경로들(`tidy` 가 정리 후보로 쓴다).
    pub fn task_worktrees(&self) -> Result<Vec<String>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT DISTINCT worktree FROM tasks WHERE worktree IS NOT NULL")?;
        let rows = stmt.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
        Ok(rows)
    }

    /// 세션이 실행한 명령 중 `worktree add` 가 들어 있는 것(구성원 id, 명령 글). 합쳐져 사라진 갈래의 것도 나온다.
    pub fn worktree_add_commands(&self) -> Result<Vec<(String, String)>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT member_id, json_extract(kind_json, '$.input.command') FROM items
             WHERE tool_use_id IS NOT NULL AND kind_json LIKE '%worktree add%'
               AND json_extract(kind_json, '$.input.command') IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// `since_ms` 뒤에 툴 입력(명령·파일 경로 등)에 `needle` 이 들어간 툴 호출이 있었으면 그 가장 늦은 때.
    /// 툴 결과는 보지 않는다(`git worktree list` 출력에 이름이 나왔다고 쓰는 중으로 치지 않으려고).
    pub fn last_tool_input_mention(&self, needle: &str, since_ms: i64) -> Result<Option<i64>> {
        let pattern = format!("%{}%", needle.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
        Ok(self.conn().query_row(
            "SELECT MAX(ts_ms) FROM items
             WHERE tool_use_id IS NOT NULL AND ts_ms > ?1
               AND json_extract(kind_json, '$.input') LIKE ?2 ESCAPE '\\'",
            params![since_ms, pattern],
            |row| row.get(0),
        )?)
    }

    /// 넘긴 일을 끝낸다(`status` 는 `done` 이나 `failed`). 이미 끝난 일이면 `None`,
    /// 방금 끝냈으면 맡긴 사람(사용자면 안쪽이 `None`)을 돌려준다.
    pub fn finish_task(&self, task_id: i64, status: &str, result: &str) -> Result<Option<Option<String>>> {
        let conn = self.conn();
        let changed = conn.execute(
            "UPDATE tasks SET status = ?1, result = ?2, ended_ms = ?3 WHERE id = ?4 AND status = 'open'",
            params![status, result, now_ms(), task_id],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        Ok(Some(conn.query_row("SELECT from_member FROM tasks WHERE id = ?1", params![task_id], |row| row.get(0))?))
    }

    /// 아직 끝나지 않은 넘긴 일의 수.
    pub fn open_task_count(&self) -> Result<i64> {
        Ok(self.conn().query_row(
            "SELECT COUNT(*) FROM tasks WHERE status = 'open' AND origin = 'handoff'",
            [],
            |row| row.get(0),
        )?)
    }

    /// 이 구성원이 넘겼거나 넘겨받아 아직 끝나지 않은 일의 수(갈래를 합쳐도 되는지 볼 때).
    pub fn open_handoffs_of(&self, member_id: &str) -> Result<i64> {
        Ok(self.conn().query_row(
            "SELECT COUNT(*) FROM tasks WHERE status = 'open' AND origin = 'handoff' AND (from_member = ?1 OR to_member = ?1)",
            params![member_id],
            |row| row.get(0),
        )?)
    }

    /// 데몬이 다시 뜨면 진행 중이던 넘긴 일은 결과를 돌려줄 수 없다. 실패로 닫는다.
    pub fn close_open_tasks(&self, reason: &str) -> Result<usize> {
        Ok(self.conn().execute(
            "UPDATE tasks SET status = 'failed', result = ?1, ended_ms = ?2 WHERE status = 'open'",
            params![reason, now_ms()],
        )?)
    }

    /// 최근 대화의 글(사용자 글, 답변, 넘긴 일)을 오래된 것부터 `limit` 개. 인계서에 붙일 원문이다.
    pub fn recent_dialogue(&self, member_id: &str, limit: u32) -> Result<Vec<(&'static str, String)>> {
        let mut lines = Vec::new();
        // 툴 호출과 알림이 섞여 있으므로 넉넉히 읽어 글만 고른다.
        for item in self.recent_items(member_id, limit.saturating_mul(6))? {
            match item.kind {
                ChatItemKind::UserText { text } => lines.push(("사용자", text)),
                ChatItemKind::AssistantText { text } => lines.push(("나", text)),
                ChatItemKind::Handoff { text, result, .. } => {
                    lines.push((if result { "돌아온 결과" } else { "넘긴 일" }, text))
                }
                ChatItemKind::ToolCall { .. } | ChatItemKind::Notice { .. } => {}
            }
        }
        let skip = lines.len().saturating_sub(limit as usize);
        Ok(lines.split_off(skip))
    }

    pub fn load_member_state(&self, member_id: &str) -> Result<MemberState> {
        let row = self
            .conn()
            .query_row(
                "SELECT model, context_used, context_window, model_choice, unread FROM member_state WHERE member_id = ?1",
                params![member_id],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<i64>>(1)?,
                        row.get::<_, Option<i64>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, i64>(4)?,
                    ))
                },
            )
            .optional()?;
        Ok(match row {
            None => MemberState::default(),
            Some((model, used, window, model_choice, unread)) => MemberState {
                model,
                context: used.map(|used| ContextUsage {
                    used_tokens: used.max(0) as u64,
                    window_tokens: window.unwrap_or(0).max(0) as u64,
                }),
                model_choice,
                unread: unread != 0,
            },
        })
    }

    pub fn save_member_state(&self, member_id: &str, state: &MemberState) -> Result<()> {
        self.conn().execute(
            "INSERT INTO member_state (member_id, model, context_used, context_window, model_choice, unread)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT (member_id) DO UPDATE SET
                 model = excluded.model,
                 context_used = excluded.context_used,
                 context_window = excluded.context_window,
                 model_choice = excluded.model_choice,
                 unread = excluded.unread",
            params![
                member_id,
                state.model,
                state.context.map(|c| c.used_tokens as i64),
                state.context.map(|c| c.window_tokens as i64),
                state.model_choice,
                state.unread,
            ],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tool_call(id: &str) -> ChatItemKind {
        ChatItemKind::ToolCall {
            tool_use_id: id.into(),
            name: "Bash".into(),
            summary: "ls".into(),
            input: json!({"command": "ls"}),
            result: None,
        }
    }

    #[test]
    fn 항목은_구성원별로_순서대로_나온다() {
        let store = Store::in_memory().unwrap();
        for i in 0..5 {
            store.insert_item("mom", ChatItemKind::UserText { text: format!("m{i}") }).unwrap();
            store.insert_item("dad", ChatItemKind::UserText { text: format!("d{i}") }).unwrap();
        }
        let items = store.recent_items("mom", 3).unwrap();
        let texts: Vec<_> = items
            .iter()
            .map(|i| match &i.kind {
                ChatItemKind::UserText { text } => text.clone(),
                other => panic!("{other:?}"),
            })
            .collect();
        assert_eq!(texts, ["m2", "m3", "m4"]);
        assert!(items.windows(2).all(|w| w[0].id < w[1].id));
    }

    #[test]
    fn 툴_결과는_같은_항목에_채워진다() {
        let store = Store::in_memory().unwrap();
        let call = store.insert_item("mom", tool_call("t1")).unwrap();
        let result = ToolResult { is_error: false, text: "ok".into(), truncated: false };

        // 다른 구성원의 같은 id 는 건드리지 않는다.
        assert!(store.set_tool_result("dad", "t1", result.clone()).unwrap().is_none());
        assert!(store.set_tool_result("mom", "없음", result.clone()).unwrap().is_none());

        let updated = store.set_tool_result("mom", "t1", result.clone()).unwrap().unwrap();
        assert_eq!(updated.id, call.id);
        assert_eq!(store.recent_items("mom", 10).unwrap(), vec![updated.clone()]);
        assert!(matches!(updated.kind, ChatItemKind::ToolCall { result: Some(r), .. } if r == result));
    }

    #[test]
    fn 끝나지_않은_툴_호출만_닫는다() {
        let store = Store::in_memory().unwrap();
        store.insert_item("mom", tool_call("done")).unwrap();
        store
            .set_tool_result("mom", "done", ToolResult { is_error: false, text: "ok".into(), truncated: false })
            .unwrap();
        store.insert_item("mom", tool_call("hang")).unwrap();

        assert_eq!(store.close_dangling_tool_calls("재시작").unwrap(), 1);
        assert_eq!(store.close_dangling_tool_calls("재시작").unwrap(), 0);
        let items = store.recent_items("mom", 10).unwrap();
        let results: Vec<_> = items
            .iter()
            .map(|i| match &i.kind {
                ChatItemKind::ToolCall { result: Some(r), .. } => (r.is_error, r.text.clone()),
                other => panic!("{other:?}"),
            })
            .collect();
        assert_eq!(results, [(false, "ok".to_owned()), (true, "재시작".to_owned())]);
    }

    #[test]
    fn 세션은_한_번에_하나만_열려_있다() {
        let store = Store::in_memory().unwrap();
        assert_eq!(store.current_session("mom").unwrap(), None);
        store.start_session("mom", "s1", "교체").unwrap();
        store.start_session("dad", "x1", "교체").unwrap();
        store.start_session("mom", "s2", "교체").unwrap();
        assert_eq!(store.current_session("mom").unwrap().as_deref(), Some("s2"));
        store.end_session("mom", "이어받기 실패").unwrap();
        assert_eq!(store.current_session("mom").unwrap(), None);
        assert_eq!(store.current_session("dad").unwrap().as_deref(), Some("x1"));
    }

    #[test]
    fn 기록이_남은_id_는_쓰인_것으로_본다() {
        let store = Store::in_memory().unwrap();
        assert!(!store.member_id_used("s7").unwrap());
        store.start_session("s7", "x", "교체").unwrap();
        store.end_session("s7", "구성원 삭제").unwrap();
        assert!(store.member_id_used("s7").unwrap());
        assert!(!store.member_id_used("s8").unwrap());
    }

    #[test]
    fn 구성원_상태를_저장하고_읽는다() {
        let store = Store::in_memory().unwrap();
        assert_eq!(store.load_member_state("mom").unwrap(), MemberState::default());
        let state = MemberState {
            model: Some("claude-x".into()),
            context: Some(ContextUsage { used_tokens: 10, window_tokens: 100 }),
            model_choice: Some("claude-y".into()),
            unread: true,
        };
        store.save_member_state("mom", &state).unwrap();
        store.save_member_state("mom", &state).unwrap();
        assert_eq!(store.load_member_state("mom").unwrap(), state);
    }

    #[test]
    fn 이어서_시킨_일은_앞_업무와_이어진다() {
        assert_eq!(follows_of("업무 #26「플레이 등급」에 이어서 그 뭐냐"), Some(26));
        assert_eq!(follows_of("  #7 이어서 해 줘"), Some(7));
        assert_eq!(follows_of("업무 #26 다시 봐 줘"), None, "「이어서」가 없으면 잇지 않는다");
        assert_eq!(follows_of("새 일\n업무 #3 에 이어서"), None, "첫 줄만 본다");
        assert_eq!(follows_of("색 #c9483f 로 이어서"), None);
        assert_eq!(follows_of("#0 이어서"), None);

        let store = Store::in_memory().unwrap();
        let first = store.create_task(None, "alice", "기능 만들어 줘", "user", None).unwrap();
        let next_text = format!("업무 #{first}「기능 만들어 줘」에 이어서 고쳐 줘");
        let next = store.create_task(None, "alice", &next_text, "user", None).unwrap();
        assert_eq!(store.link_follow(next, &next_text).unwrap(), Some(first));
        assert_eq!(store.task_info(next).unwrap().unwrap().follows, Some(first));
        assert_eq!(store.task_info(first).unwrap().unwrap().follows, None);
        // 없는 업무나 뒤에 생긴 업무에는 잇지 않는다.
        let ghost = store.create_task(None, "alice", "업무 #999 에 이어서", "user", None).unwrap();
        assert_eq!(store.link_follow(ghost, "업무 #999 에 이어서").unwrap(), None);
        assert_eq!(store.link_follow(first, &format!("업무 #{next} 에 이어서")).unwrap(), None);
    }

    #[test]
    fn 바로_전에_시킨_일을_찾고_떼어_낸다() {
        let store = Store::in_memory().unwrap();
        let a = store.create_task(None, "alice", "하나", "user", None).unwrap();
        let handed = store.create_task(Some("alice"), "bob", "넘긴 일", "handoff", Some(a)).unwrap();
        let other = store.create_task(None, "bob", "보배에게 직접", "user", None).unwrap();
        let b = store.create_task(None, "alice", "둘", "user", None).unwrap();
        // 넘긴 일과 다른 식구의 일은 건너뛴다.
        assert_eq!(store.previous_user_task("alice", b).unwrap(), Some(a));
        assert_eq!(store.previous_user_task("alice", a).unwrap(), None);
        assert_eq!(store.previous_user_task("bob", b).unwrap(), Some(other));
        let _ = handed;
        store.set_follows(b, Some(a)).unwrap();
        assert_eq!(store.task_info(b).unwrap().unwrap().follows, Some(a));
        store.set_follows(b, None).unwrap();
        assert_eq!(store.task_info(b).unwrap().unwrap().follows, None);
        assert!(store.set_follows(999, None).is_err());
        // 지운 업무에는 잇지 않는다.
        store.finish_task(a, "done", "끝").unwrap();
        store.finish_task(handed, "done", "끝").unwrap();
        store.delete_task(a).unwrap();
        assert_eq!(store.previous_user_task("alice", b).unwrap(), None);
    }

    #[test]
    fn 예전_업무도_글로_이어진_것은_잇는다() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE tasks (id INTEGER PRIMARY KEY, text TEXT, origin TEXT, follows INTEGER);
             INSERT INTO tasks VALUES (1, '처음', 'user', NULL), (2, '업무 #1「처음」에 이어서 더', 'user', NULL),
                                      (3, '업무 #1 에 이어서', 'handoff', NULL), (4, '업무 #9 에 이어서', 'user', NULL);",
        )
        .unwrap();
        backfill_follows(&conn).unwrap();
        let got: Vec<(i64, Option<i64>)> = conn
            .prepare("SELECT id, follows FROM tasks ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(got, [(1, None), (2, Some(1)), (3, None), (4, None)]);
    }

    #[test]
    fn 넘긴_일은_한_번만_끝난다() {
        let store = Store::in_memory().unwrap();
        let by_member = store.create_task(Some("alice"), "bob", "고쳐 줘", "handoff", None).unwrap();
        let by_user = store.create_task(None, "alice", "찾아 줘", "handoff", None).unwrap();
        assert_eq!(store.open_task_count().unwrap(), 2);
        store.set_task_worktree(by_member, "D:/w/task-1").unwrap();

        assert_eq!(store.finish_task(by_member, "done", "다 했어").unwrap(), Some(Some("alice".to_owned())));
        // 두 번째로 끝내려 하면 아무 일도 없다(결과를 두 번 돌려주지 않는다).
        assert_eq!(store.finish_task(by_member, "failed", "또").unwrap(), None);
        assert_eq!(store.finish_task(by_user, "done", "찾았어").unwrap(), Some(None));
        assert_eq!(store.finish_task(999, "done", "없는 일").unwrap(), None);
        assert_eq!(store.open_task_count().unwrap(), 0);

        store.create_task(None, "alice", "남은 일", "handoff", None).unwrap();
        assert_eq!(store.close_open_tasks("데몬이 다시 떴어요").unwrap(), 1);
        assert_eq!(store.open_task_count().unwrap(), 0);

        // 대화로 시킨 일은 넘긴 일의 한도에 들지 않고, 넘긴 일을 아래에 거느린다.
        let mission = store.create_task(None, "alice", "기능 만들어 줘", "user", None).unwrap();
        assert_eq!(store.open_task_count().unwrap(), 0);
        let child = store.create_task(Some("alice"), "bob", "이 부분 해 줘", "handoff", Some(mission)).unwrap();
        assert_eq!(store.open_children(mission).unwrap(), 1);
        store.set_task_result(mission, "보배한테 맡겼어").unwrap();
        store.add_task_tools(mission, 2).unwrap();
        store.add_task_tools(mission, 1).unwrap();
        let info = store.task_info(mission).unwrap().unwrap();
        assert_eq!((info.status.as_str(), info.result.as_deref(), info.tools, info.origin.as_str()), ("open", Some("보배한테 맡겼어"), 3, "user"));
        store.finish_task(child, "done", "했어").unwrap();
        assert_eq!(store.open_children(mission).unwrap(), 0);
        let recent = store.recent_tasks(2).unwrap();
        assert_eq!(recent.iter().map(|t| (t.id, t.parent)).collect::<Vec<_>>(), [(child, Some(mission)), (mission, None)]);
        assert_eq!(store.task_info(9999).unwrap(), None);

        // 지우기: 하는 중인 일이 섞여 있으면 거절하고, 끝난 뒤에는 넘긴 일까지 목록에서 빠진다.
        let live = store.create_task(None, "alice", "하는 중", "user", None).unwrap();
        let live_kid = store.create_task(Some("alice"), "bob", "넘긴 일", "handoff", Some(live)).unwrap();
        assert!(store.delete_task(live).unwrap_err().to_string().contains("하는 중"));
        store.finish_task(live_kid, "done", "끝").unwrap();
        store.finish_task(live, "done", "끝").unwrap();
        let mut gone = store.delete_task(live).unwrap();
        gone.sort();
        assert_eq!(gone, [live, live_kid]);
        let left: Vec<i64> = store.recent_tasks(50).unwrap().iter().map(|t| t.id).collect();
        assert!(!left.contains(&live) && !left.contains(&live_kid) && left.contains(&mission));
        assert!(store.delete_task(9999).is_err());
    }

    #[test]
    fn 닫은_세션은_가장_최근_것일_때만_다시_연다() {
        let store = Store::in_memory().unwrap();
        store.start_session("s1", "a", "처음").unwrap();
        store.end_session("s1", "구성원 삭제").unwrap();
        assert_eq!(store.current_session("s1").unwrap(), None);
        assert!(!store.reopen_session("s1", "다른 세션").unwrap());
        assert!(store.reopen_session("s1", "a").unwrap());
        assert_eq!(store.current_session("s1").unwrap().as_deref(), Some("a"));
        // 열려 있으면 다시 열 것이 없다. 그 뒤 새 세션이 생겼으면 옛 세션은 열지 않는다.
        assert!(!store.reopen_session("s1", "a").unwrap());
        store.start_session("s1", "b", "교체").unwrap();
        store.end_session("s1", "구성원 삭제").unwrap();
        assert!(!store.reopen_session("s1", "a").unwrap());
        assert!(store.reopen_session("s1", "b").unwrap());
    }

    #[test]
    fn 업무에는_첫_어림만_남긴다() {
        let store = Store::in_memory().unwrap();
        let id = store.create_task(None, "alice", "일", "user", None).unwrap();
        let read = || store.conn().query_row("SELECT est_secs FROM tasks WHERE id = ?1", params![id], |r| r.get::<_, Option<u32>>(0)).unwrap();
        assert_eq!(read(), None);
        store.set_task_estimate(id, 500).unwrap();
        store.set_task_estimate(id, 60).unwrap();
        assert_eq!(read(), Some(500));
    }

    #[test]
    fn 지운_업무는_휴지통에_있고_되살린다() {
        let store = Store::in_memory().unwrap();
        let root = store.create_task(None, "alice", "큰 일", "user", None).unwrap();
        let kid = store.create_task(Some("alice"), "bob", "작은 일", "handoff", Some(root)).unwrap();
        let other = store.create_task(None, "alice", "따로", "user", None).unwrap();
        for id in [kid, root, other] {
            store.finish_task(id, "done", "끝").unwrap();
        }
        store.delete_task(root).unwrap();
        // 휴지통에는 맨 위의 일만, 함께 지운 수와 함께 보인다.
        let trash = store.deleted_tasks(0).unwrap();
        assert_eq!(trash.iter().map(|d| (d.task.id, d.count)).collect::<Vec<_>>(), [(root, 2)]);
        assert!(trash[0].deleted_ms > 0);
        // 오래전 기준으로 거르면 안 보인다.
        assert!(store.deleted_tasks(now_ms() + 1000).unwrap().is_empty());
        let mut back = store.restore_task(root).unwrap();
        back.sort();
        assert_eq!(back, [root, kid]);
        assert!(store.deleted_tasks(0).unwrap().is_empty());
        assert_eq!(store.recent_tasks(10).unwrap().len(), 3);
        assert!(store.restore_task(root).is_err());
        assert!(store.restore_task(other).is_err());
    }

    #[test]
    fn 턴의_사용량을_업무와_날짜에_더한다() {
        let store = Store::in_memory().unwrap();
        let task = store.create_task(None, "mom", "일", "user", None).unwrap();
        store.record_turn("mom", Some(task), 0.25, 1000, 50, 4000).unwrap();
        store.record_turn("mom", Some(task), 0.5, 2000, 70, 6000).unwrap();
        store.record_turn("mom", None, 0.125, 10, 1, 100).unwrap();
        store.record_turn("dad", None, 1.0, 5, 5, 5).unwrap();
        let info = store.task_info(task).unwrap().unwrap();
        assert_eq!((info.cost_usd, info.tokens_in, info.tokens_out, info.work_ms), (0.75, 3000, 120, 10_000));
        let days = store.usage_days(7).unwrap();
        let mom = days.iter().find(|d| d.member_id == "mom").unwrap();
        assert_eq!((mom.turns, mom.cost_usd, mom.tokens_in, mom.tokens_out, mom.work_ms), (3, 0.875, 3010, 121, 10_100));
        assert_eq!(days.len(), 2);
        assert_eq!(mom.day.len(), 10);
    }

    #[test]
    fn 예약을_저장하고_고치고_지운다() {
        let store = Store::in_memory().unwrap();
        let edit = nh_proto::ScheduleEdit {
            id: None,
            member_id: "mom".into(),
            text: "아침 정리".into(),
            time: "09:00".into(),
            weekdays: vec![1, 3, 5],
            once: None,
            enabled: true,
        };
        let id = store.save_schedule(&edit).unwrap();
        let (saved, created) = store.schedules().unwrap().remove(0);
        assert_eq!((saved.weekdays.clone(), saved.last_run_ms, saved.enabled), (vec![1, 3, 5], None, true));
        assert!(created > 0);
        // 고치면 마지막 실행 시각이 지금으로 당겨진다.
        store.save_schedule(&nh_proto::ScheduleEdit { id: Some(id), weekdays: vec![], ..edit.clone() }).unwrap();
        let (saved, _) = store.schedules().unwrap().remove(0);
        assert!(saved.weekdays.is_empty() && saved.last_run_ms.is_some());
        store.mark_schedule_run(id, 42, true).unwrap();
        let (saved, _) = store.schedules().unwrap().remove(0);
        assert_eq!((saved.last_run_ms, saved.enabled), (Some(42), false));
        assert!(store.save_schedule(&nh_proto::ScheduleEdit { id: Some(999), ..edit }).is_err());
        store.remove_schedule(id).unwrap();
        assert!(store.schedules().unwrap().is_empty());
        assert!(store.remove_schedule(id).is_err());
        let offset = store.local_offset_secs().unwrap();
        assert!((-14 * 3600..=14 * 3600).contains(&offset));
    }

    #[test]
    fn 최근_대화는_글만_오래된_것부터() {
        let store = Store::in_memory().unwrap();
        store.insert_item("mom", ChatItemKind::UserText { text: "하나".into() }).unwrap();
        store.insert_item("mom", tool_call("t1")).unwrap();
        store.insert_item("mom", ChatItemKind::AssistantText { text: "둘".into() }).unwrap();
        store.insert_item("mom", ChatItemKind::Notice { level: nh_proto::NoticeLevel::Info, text: "알림".into() }).unwrap();
        store
            .insert_item(
                "mom",
                ChatItemKind::Handoff { task_id: 1, from: Some("mom".into()), to: "kid".into(), text: "셋".into(), result: false },
            )
            .unwrap();
        store.insert_item("mom", ChatItemKind::UserText { text: "넷".into() }).unwrap();
        store.insert_item("dad", ChatItemKind::UserText { text: "남의 것".into() }).unwrap();

        assert_eq!(
            store.recent_dialogue("mom", 10).unwrap(),
            [("사용자", "하나".to_owned()), ("나", "둘".to_owned()), ("넘긴 일", "셋".to_owned()), ("사용자", "넷".to_owned())]
        );
        assert_eq!(store.recent_dialogue("mom", 2).unwrap(), [("넘긴 일", "셋".to_owned()), ("사용자", "넷".to_owned())]);
    }

    #[test]
    fn 고른_모델이_설정보다_우선한다() {
        let state = |choice: Option<&str>| MemberState { model_choice: choice.map(str::to_owned), ..Default::default() };
        // 고른 적 없음: 설정 파일의 값.
        assert_eq!(state(None).effective_model(Some("cfg")).as_deref(), Some("cfg"));
        assert_eq!(state(None).effective_model(None), None);
        // 골랐음: 고른 값.
        assert_eq!(state(Some("pick")).effective_model(Some("cfg")).as_deref(), Some("pick"));
        // "기본 모델" 을 골랐음: 설정 파일의 값도 쓰지 않는다.
        assert_eq!(state(Some("")).effective_model(Some("cfg")), None);
    }

    #[test]
    fn 먼저_만든_저장소에_새_열을_채운다() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE member_state (member_id TEXT PRIMARY KEY, model TEXT, context_used INTEGER, context_window INTEGER);
             INSERT INTO member_state VALUES ('mom', 'claude-x', 5, 50);",
        )
        .unwrap();
        let store = Store::init(conn).unwrap();
        let loaded = store.load_member_state("mom").unwrap();
        assert_eq!(loaded.model.as_deref(), Some("claude-x"));
        assert_eq!(loaded.model_choice, None);
        // 두 번 열어도 문제없다.
        let mut again = loaded.clone();
        again.model_choice = Some("claude-y".into());
        store.save_member_state("mom", &again).unwrap();
        assert_eq!(store.load_member_state("mom").unwrap(), again);
    }
}
