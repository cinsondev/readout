//! 工程级的 agent 记忆：Claude Code 写在 `~/.claude/projects/<编码路径>/memory/` 下的 md，
//! 以及各家 agent 放在仓库里的说明文件（CLAUDE.md / AGENTS.md / GEMINI.md / .cursor/rules）。
//!
//! 记忆在工程目录之外，前端仍然只凭 `(projectId, key)` 访问：key 由这里发放、由这里解析，
//! 解析时重新算一遍该工程的记忆目录再走 `resolve_in_root`，绝对路径不出进程。
//!
//! Claude Code 的目录名是把路径里所有非字母数字换成 `-`，不可逆（`my-note` 本身就带连字符），
//! 所以只做正向匹配：挂载路径编码后比前缀，剩下的部分沿真实子目录逐段对上。
//! 挂的是父目录时，子目录里跑过 agent 的记忆按「工作目录」归到这个工程下。
//!
//! 说明文件本身就在工程里，按普通文档打开；这里只负责把它们挑出来、软链去重。

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::config::MemorySettings;

pub const AGENT_CLAUDE: &str = "claude";
/// 每条记忆所在目录里的索引文件。
pub const INDEX_FILE: &str = "MEMORY.md";
/// 子目录匹配的最大深度。再深的工作目录几乎不存在，也防止病态目录树拖慢。
const MAX_DEPTH: usize = 8;

// ——————————————————————— 记忆目录的发现 ———————————————————————

fn encode_str(s: &str) -> String {
    s.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

/// Claude Code 给一个工作目录起的目录名。
pub fn encode(path: &Path) -> String {
    encode_str(&path.to_string_lossy())
}

/// Claude Code 配置目录的来源：设置里指定 / 进程环境的 `CLAUDE_CONFIG_DIR` / `~/.claude`。
pub const HOME_CUSTOM: &str = "custom";
pub const HOME_ENV: &str = "env";
pub const HOME_DEFAULT: &str = "default";

/// 生效的 Claude Code 配置目录，给设置页与空状态展示「在哪找的、为什么是这里」。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeHome {
    /// 展示用（家目录缩成 `~`）
    pub dir: String,
    /// custom | env | default
    pub source: &'static str,
}

/// 生效的配置目录：设置 > 进程环境 > 默认。同一时刻只认一套，与 Claude Code 自己的规则一致；
/// 指定的目录后来不见了也不悄悄退回默认，否则用户看到的是另一套记忆却不知道。
pub fn claude_home(custom: Option<&Path>) -> Option<(PathBuf, &'static str)> {
    if let Some(d) = custom {
        return Some((d.to_path_buf(), HOME_CUSTOM));
    }
    if let Some(d) = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|d| !d.is_empty()) {
        return Some((PathBuf::from(d), HOME_ENV));
    }
    crate::config::home_dir().map(|h| (h.join(".claude"), HOME_DEFAULT))
}

/// `<配置目录>/projects`。
pub fn claude_projects_dir(custom: Option<&Path>) -> Option<PathBuf> {
    claude_home(custom).map(|(d, _)| d.join("projects"))
}

/// `claude_home` 的展示版：目录缩写成 `~` 开头，连同来源一起给前端。
pub fn claude_home_info(custom: Option<&Path>) -> Option<ClaudeHome> {
    claude_home(custom).map(|(d, source)| ClaudeHome {
        dir: display_path(&d),
        source,
    })
}

/// 用户选的目录得像个 Claude Code 配置目录。最容易误选的是账号切换工具的上一级
/// （`accounts/`），那里没有 `projects/`，在这一步挡住，免得选完列表一片空白还不知道为什么。
pub fn check_claude_home(p: &Path) -> crate::error::Result<PathBuf> {
    let p = dunce::canonicalize(p).map_err(|e| {
        crate::error::Error::msg(crate::l10n!(
            "Could not read the folder: {e}" | "目录读不到：{e}"
        ))
    })?;
    if !p.join("projects").is_dir() {
        crate::bail!(
            "This doesn’t look like a Claude Code configuration folder (no projects/ inside)"
                | "这里不像 Claude Code 的配置目录（没有 projects/）"
        );
    }
    Ok(p)
}

/// 一个工作目录对应的记忆目录。`workdir` 是相对工程根的路径，根本身是空串。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemDir {
    pub workdir: String,
    pub dir: PathBuf,
}

/// 找出属于 `root` 这个工程的全部 Claude Code 记忆目录。`root` 须是 canonical 路径。
pub fn claude_dirs(
    projects_dir: &Path,
    root: &Path,
    sub_dirs: bool,
    worktrees: bool,
) -> Vec<MemDir> {
    let prefix = encode(root);
    let Ok(rd) = std::fs::read_dir(projects_dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let Some(rest) = name.strip_prefix(&prefix) else {
            continue;
        };
        let workdir = if rest.is_empty() {
            Some(String::new())
        } else if sub_dirs && rest.starts_with('-') {
            match_rest(root, rest, worktrees, 0)
        } else {
            None
        };
        let dir = e.path().join("memory");
        if let (Some(workdir), true) = (workdir, dir.is_dir()) {
            out.push(MemDir { workdir, dir });
        }
    }
    out.sort_by(|a, b| a.workdir.cmp(&b.workdir));
    out
}

/// 把编码剩下的 `-a-b-c` 沿 `base` 下的真实目录逐段对上，返回相对路径。
/// 同一串可能有多种切法（`a-b` 是一个目录还是 `a/b`），以磁盘上真实存在的为准。
fn match_rest(base: &Path, rest: &str, worktrees: bool, depth: usize) -> Option<String> {
    if depth >= MAX_DEPTH {
        return None;
    }
    let mut names: Vec<String> = std::fs::read_dir(base)
        .ok()?
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    for n in names {
        // 隐藏目录只放行 agent 的 worktree（.claude/worktrees/x），且要用户在设置里打开
        if n.starts_with('.') && !(worktrees && n == ".claude") {
            continue;
        }
        let seg = format!("-{}", encode_str(&n));
        let Some(tail) = rest.strip_prefix(&seg) else {
            continue;
        };
        let path = base.join(&n);
        if !path.is_dir() {
            continue;
        }
        if tail.is_empty() {
            return Some(n);
        }
        if tail.starts_with('-') {
            if let Some(sub) = match_rest(&path, tail, worktrees, depth + 1) {
                return Some(format!("{n}/{sub}"));
            }
        }
    }
    None
}

// ——————————————————————— 单条记忆的解析 ———————————————————————

/// frontmatter 里我们关心的字段。Claude Code 把 type 放在 metadata 下，
/// 早期的记忆则是顶层 type，这里不分层级，先到先得。
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Front {
    pub name: Option<String>,
    pub description: Option<String>,
    pub kind: Option<String>,
}

/// 只认 `key: value` 这种单行写法，不引 YAML 解析器：要的就三个字段，缩进的嵌套键按行照样取得到。
pub fn parse_front(text: &str) -> Front {
    let mut f = Front::default();
    let mut lines = text.lines();
    if lines.next().map(str::trim_end) != Some("---") {
        return f;
    }
    for line in lines {
        if line.trim_end() == "---" {
            break;
        }
        let Some((k, v)) = line.trim_start().split_once(':') else {
            continue;
        };
        let v = v.trim().trim_matches(|c| c == '"' || c == '\'').trim();
        if v.is_empty() {
            continue;
        }
        let slot = match k.trim() {
            "name" => &mut f.name,
            "description" => &mut f.description,
            "type" => &mut f.kind,
            _ => continue,
        };
        if slot.is_none() {
            *slot = Some(v.to_string());
        }
    }
    f
}

/// MEMORY.md 里的 `[标题](file.md)`，按出现顺序。
pub fn parse_index(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(open) = rest.find('[') {
        let after = &rest[open + 1..];
        let Some(close) = after.find("](") else { break };
        let title = &after[..close];
        let tail = &after[close + 2..];
        let Some(end) = tail.find(')') else { break };
        let target = tail[..end].trim();
        if target.ends_with(".md") && !target.contains('/') && !title.contains('[') {
            out.push((title.trim().to_string(), target.to_string()));
        }
        rest = &tail[end..];
    }
    out
}

fn stem(file: &str) -> &str {
    file.strip_suffix(".md").unwrap_or(file)
}

// ——————————————————————— key ———————————————————————

/// 记忆的 key：`agent|workdir|file`。前端只把它当不透明字符串用。
pub fn make_key(agent: &str, workdir: &str, file: &str) -> String {
    format!("{agent}|{workdir}|{file}")
}

/// 拆 key。文件名里带路径分隔符的一律不认 —— key 来自前端，这是进 `resolve_in_root` 之前的第一道筛。
pub fn parse_key(key: &str) -> Option<(&str, &str, &str)> {
    let mut it = key.splitn(3, '|');
    let (a, w, f) = (it.next()?, it.next()?, it.next()?);
    (!f.is_empty() && !f.contains(['/', '\\'])).then_some((a, w, f))
}

// ——————————————————————— 给前端的模型 ———————————————————————

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryItem {
    pub key: String,
    pub agent: String,
    pub workdir: String,
    pub file: String,
    pub title: String,
    pub description: String,
    /// feedback | project | reference | user | index | 其他原样透传
    pub kind: String,
    pub mtime: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub agent: String,
    pub workdir: String,
    /// 只用于展示（`~` 开头），任何命令都不接受它
    pub dir: String,
    pub count: usize,
}

/// 仓库里的 agent 说明文件。按普通文档打开。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Instruction {
    pub rel: String,
    pub agents: Vec<String>,
    /// 它是另一份说明文件的软链（AGENTS.md → CLAUDE.md）时，指向那一份
    pub alias_of: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryScan {
    pub project_id: String,
    pub sources: Vec<Source>,
    pub items: Vec<MemoryItem>,
    pub instructions: Vec<Instruction>,
    /// 生效的 Claude Code 配置目录；没勾 Claude Code 时为 None。空状态据此说明「在哪没找到」
    pub claude_home: Option<ClaudeHome>,
    pub checked_at: i64,
}

/// 一条记忆的原始数据。
pub struct Raw {
    pub key: String,
    pub agent: String,
    pub workdir: String,
    pub file: String,
    pub text: String,
    pub mtime: i64,
}

/// 读一个记忆目录下的全部 md（只看第一层）。
pub fn read_dir(md: &MemDir, agent: &str) -> Vec<Raw> {
    let Ok(rd) = std::fs::read_dir(&md.dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for e in rd.flatten() {
        let file = e.file_name().to_string_lossy().into_owned();
        let path = e.path();
        if !file.ends_with(".md") || !path.is_file() {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        out.push(Raw {
            key: make_key(agent, &md.workdir, &file),
            agent: agent.to_string(),
            workdir: md.workdir.clone(),
            file,
            mtime: path
                .metadata()
                .map(|m| crate::scan::mtime_of(&m))
                .unwrap_or(0),
            text,
        });
    }
    out
}

/// 展示用路径：家目录换成 `~`。
pub fn display_path(p: &Path) -> String {
    // 按路径分量比，不按字符串前缀：家目录是 `/Users/a` 时 `/Users/ab/x` 不该变成 `~b/x`
    match crate::config::home_dir().and_then(|h| p.strip_prefix(h).ok().map(Path::to_path_buf)) {
        Some(rest) if rest.as_os_str().is_empty() => "~".to_string(),
        Some(rest) => format!("~{}{}", std::path::MAIN_SEPARATOR, rest.to_string_lossy()),
        None => p.to_string_lossy().into_owned(),
    }
}

// ——————————————————————— 说明文件 ———————————————————————

const INSTRUCTION_FILES: &[(&str, &str)] = &[
    ("CLAUDE.md", "claude"),
    ("CLAUDE.local.md", "claude"),
    ("AGENTS.md", "codex"),
    ("AGENTS.md", "opencode"),
    ("GEMINI.md", "gemini"),
];

/// 挑出说明文件。`doc_rels` 是该工程扫描出的文档（嵌套工程里的 CLAUDE.md 在这里），
/// 根目录下的另外直接探测一次 —— 软链和 .cursor 这种隐藏目录扫描不一定收。
pub fn instructions(root: &Path, doc_rels: &[String], agents: &[String]) -> Vec<Instruction> {
    let on = |a: &str| agents.iter().any(|x| x == a);
    let agents_of = |name: &str| -> Vec<String> {
        INSTRUCTION_FILES
            .iter()
            .filter(|(f, a)| *f == name && on(a))
            .map(|(_, a)| a.to_string())
            .collect()
    };
    let mut rels: Vec<String> = Vec::new();
    for (f, _) in INSTRUCTION_FILES {
        if root.join(f).symlink_metadata().is_ok() && !rels.iter().any(|r| r == f) {
            rels.push(f.to_string());
        }
    }
    for r in doc_rels {
        let name = r.rsplit('/').next().unwrap_or(r);
        if INSTRUCTION_FILES.iter().any(|(f, _)| *f == name) && !rels.contains(r) {
            rels.push(r.clone());
        }
    }
    if on("cursor") {
        if let Ok(rd) = std::fs::read_dir(root.join(".cursor/rules")) {
            let mut found: Vec<String> = rd
                .flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|n| n.ends_with(".mdc") || n.ends_with(".md"))
                .map(|n| format!(".cursor/rules/{n}"))
                .collect();
            found.sort();
            rels.extend(found);
        }
    }
    // 根目录的排前面，其余按路径
    rels.sort_by(|a, b| (a.contains('/'), a).cmp(&(b.contains('/'), b)));

    // (rel, 指向的真实文件, 自己是不是软链)。同一份内容以真实文件为主，软链标成它的别名
    let resolved: Vec<(String, PathBuf, bool)> = rels
        .into_iter()
        .filter_map(|rel| {
            let p = root.join(&rel);
            let link = p.symlink_metadata().ok()?.file_type().is_symlink();
            Some((rel, dunce::canonicalize(p).ok()?, link))
        })
        .collect();
    let mut primary: HashMap<&PathBuf, &str> = HashMap::new();
    for (rel, canon, link) in &resolved {
        match primary.get(canon) {
            None => {
                primary.insert(canon, rel);
            }
            Some(_) if !link => {
                primary.insert(canon, rel);
            }
            Some(_) => {}
        }
    }
    let mut out = Vec::new();
    for (rel, canon, _) in &resolved {
        let agents = if rel.starts_with(".cursor/") {
            vec!["cursor".to_string()]
        } else {
            agents_of(rel.rsplit('/').next().unwrap_or(rel))
        };
        if agents.is_empty() {
            continue;
        }
        let main = primary.get(canon).copied().unwrap_or(rel);
        out.push(Instruction {
            rel: rel.clone(),
            agents,
            alias_of: (main != rel).then(|| main.to_string()),
        });
    }
    out
}

// ——————————————————————— 组装 ———————————————————————

/// `scan` 的入参。记忆目录与配置目录由命令层按设置算好传进来，这里不读配置，测试可以直接喂。
pub struct Input<'a> {
    pub project_id: &'a str,
    pub root: &'a Path,
    pub settings: &'a MemorySettings,
    pub dirs: &'a [MemDir],
    pub doc_rels: &'a [String],
    pub claude_home: Option<ClaudeHome>,
    pub now: i64,
}

/// 扫一个工程的记忆：全部条目按修改时间倒序，MEMORY.md 是入口，固定排第一。
pub fn scan(input: &Input) -> MemoryScan {
    let st = input.settings;
    let claude_on = st.agents.iter().any(|a| a == AGENT_CLAUDE);
    let mut raws: Vec<Raw> = Vec::new();
    let mut sources = Vec::new();
    // 标题优先取 MEMORY.md 里给它起的名字：那是 agent 写给人看的，比 frontmatter 的 name 可读
    let mut titles: HashMap<(String, String), String> = HashMap::new();
    for md in input.dirs.iter().filter(|_| claude_on) {
        let r = read_dir(md, AGENT_CLAUDE);
        sources.push(Source {
            agent: AGENT_CLAUDE.into(),
            workdir: md.workdir.clone(),
            dir: display_path(&md.dir),
            count: r.iter().filter(|x| x.file != INDEX_FILE).count(),
        });
        raws.extend(r);
        if let Ok(idx) = std::fs::read_to_string(md.dir.join(INDEX_FILE)) {
            for (title, file) in parse_index(&idx) {
                titles.entry((md.workdir.clone(), file)).or_insert(title);
            }
        }
    }
    if !st.show_index {
        raws.retain(|r| r.file != INDEX_FILE);
    }

    let mut items: Vec<MemoryItem> = raws
        .into_iter()
        .map(|r| {
            let is_index = r.file == INDEX_FILE;
            let f = parse_front(&r.text);
            let title = titles
                .get(&(r.workdir.clone(), r.file.clone()))
                .cloned()
                .or_else(|| is_index.then(|| crate::l10n!("Memory index" | "记忆索引")))
                .or(f.name)
                .unwrap_or_else(|| stem(&r.file).to_string());
            MemoryItem {
                key: r.key,
                agent: r.agent,
                workdir: r.workdir,
                file: r.file,
                title,
                description: f.description.unwrap_or_default(),
                kind: if is_index {
                    "index".into()
                } else {
                    f.kind.unwrap_or_default()
                },
                mtime: r.mtime,
            }
        })
        .collect();
    items.sort_by(|a, b| {
        (b.kind == "index")
            .cmp(&(a.kind == "index"))
            .then_with(|| b.mtime.cmp(&a.mtime))
            .then_with(|| a.title.cmp(&b.title))
    });

    MemoryScan {
        project_id: input.project_id.to_string(),
        sources,
        items,
        instructions: instructions(input.root, input.doc_rels, &st.agents),
        claude_home: input.claude_home.clone().filter(|_| claude_on),
        checked_at: input.now,
    }
}

// ——————————————————————— 搜索 ———————————————————————

/// ⌘K「记忆」范围里的一个工程：它名下的记忆目录由命令层按设置算好。
pub struct SearchTarget<'a> {
    pub project_id: &'a str,
    pub project_name: &'a str,
    pub dirs: Vec<MemDir>,
}

/// 一条命中。片段拆成三段，与文档搜索的 `SearchHit` 同一做法。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryHit {
    pub project_id: String,
    pub project_name: String,
    pub key: String,
    pub title: String,
    pub kind: String,
    pub workdir: String,
    pub mtime: i64,
    pub score: i32,
    pub before: String,
    pub matched: String,
    pub after: String,
}

/// frontmatter 之后的正文。片段从这里取，不然命中会落在 `description:` 那一行上。
fn body_of(text: &str) -> &str {
    let Some(rest) = text.strip_prefix("---\n") else {
        return text;
    };
    match rest.find("\n---") {
        Some(i) => rest[i + 4..].split_once('\n').map_or("", |(_, b)| b),
        None => text,
    }
}

/// 子串匹配，与文档搜索同一套打分思路：标题 > 描述 > 正文出现次数。
/// 记忆量级是每个工程几十到几百条、每条几 KB，逐条读盘足够快，不建索引。
/// MEMORY.md 只是索引，不参与。
pub fn search(targets: &[SearchTarget], query: &str, limit: usize) -> Vec<MemoryHit> {
    let ql = query.trim().to_lowercase();
    if ql.is_empty() {
        return Vec::new();
    }
    let mut hits = Vec::new();
    for t in targets {
        for md in &t.dirs {
            let titles: HashMap<String, String> = std::fs::read_to_string(md.dir.join(INDEX_FILE))
                .map(|idx| parse_index(&idx).into_iter().map(|(t, f)| (f, t)).collect())
                .unwrap_or_default();
            for r in read_dir(md, AGENT_CLAUDE) {
                if r.file == INDEX_FILE {
                    continue;
                }
                let f = parse_front(&r.text);
                let title = titles
                    .get(&r.file)
                    .cloned()
                    .or(f.name)
                    .unwrap_or_else(|| stem(&r.file).to_string());
                let desc = f.description.unwrap_or_default();
                let mut score = 0;
                let tl = title.to_lowercase();
                if tl == ql {
                    score += 400;
                } else if tl.contains(&ql) {
                    score += 200;
                }
                if desc.to_lowercase().contains(&ql) {
                    score += 80;
                }
                let text = body_of(&r.text);
                let body = text.to_lowercase();
                let (before, matched, after) = match body.find(&ql) {
                    Some(pos) => {
                        score += 10 + body.matches(&ql).count().min(20) as i32 * 3;
                        // 片段从原文切，位置先从小写文本换算回来
                        let (start, end) = crate::search::orig_span(text, pos, ql.len());
                        crate::search::split_around(text, start, end - start)
                    }
                    // 标题或描述命中：片段退成描述，结果行仍能看出这条讲什么
                    None => (String::new(), String::new(), desc),
                };
                if score == 0 {
                    continue;
                }
                hits.push(MemoryHit {
                    project_id: t.project_id.to_string(),
                    project_name: t.project_name.to_string(),
                    key: r.key,
                    title,
                    kind: f.kind.unwrap_or_default(),
                    workdir: r.workdir,
                    mtime: r.mtime,
                    score,
                    before,
                    matched,
                    after,
                });
            }
        }
    }
    hits.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| b.mtime.cmp(&a.mtime)));
    hits.truncate(limit);
    hits
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tmpdir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("readout-memory-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        dunce::canonicalize(d).unwrap()
    }

    #[test]
    fn encode_matches_claude_code() {
        assert_eq!(
            encode(Path::new("/Users/a/Work/code/my-note/frontend/x.y")),
            "-Users-a-Work-code-my-note-frontend-x-y"
        );
    }

    #[test]
    fn custom_claude_home_wins_and_is_kept_even_if_missing() {
        // 不碰进程环境：测试是并行跑的，改 CLAUDE_CONFIG_DIR 会串到别的用例
        let gone = Path::new("/nonexistent/claude-home");
        let (d, src) = claude_home(Some(gone)).unwrap();
        assert_eq!((d.as_path(), src), (gone, HOME_CUSTOM));
        assert_eq!(
            claude_projects_dir(Some(gone)).unwrap(),
            gone.join("projects")
        );
    }

    #[test]
    fn check_claude_home_requires_projects_dir() {
        let base = tmpdir("home");
        let acct = base.join("accounts");
        fs::create_dir_all(acct.join("a/config/projects")).unwrap();
        assert!(
            check_claude_home(&acct).is_err(),
            "账号切换工具的上一级不算"
        );
        assert!(check_claude_home(&base.join("missing")).is_err());
        let ok = check_claude_home(&acct.join("a/config")).unwrap();
        assert_eq!(ok, acct.join("a/config"));
    }

    #[test]
    fn finds_root_and_sub_workdirs_by_real_directories() {
        let base = tmpdir("dirs");
        let root = base.join("code/my-note");
        fs::create_dir_all(root.join("frontend/my-note-app")).unwrap();
        fs::create_dir_all(root.join("backend")).unwrap();
        let projects = base.join("projects");
        let enc = encode(&root);
        for suffix in ["", "-frontend-my-note-app", "-backend", "-ghost"] {
            fs::create_dir_all(projects.join(format!("{enc}{suffix}/memory"))).unwrap();
        }
        // 兄弟工程 my-note-skill 也以同样的前缀开头，但它不在 root 下
        fs::create_dir_all(projects.join(format!("{enc}-skill/memory"))).unwrap();

        let got: Vec<String> = claude_dirs(&projects, &root, true, false)
            .into_iter()
            .map(|m| m.workdir)
            .collect();
        assert_eq!(got, vec!["", "backend", "frontend/my-note-app"]);
        let only_root: Vec<String> = claude_dirs(&projects, &root, false, false)
            .into_iter()
            .map(|m| m.workdir)
            .collect();
        assert_eq!(only_root, vec![""]);
    }

    #[test]
    fn front_reads_nested_metadata() {
        let f = parse_front(
            "---\nname: a\ndescription: \"一句话\"\nmetadata:\n  type: project\n  modified: 2026-10-15T02:53:20.812Z\n---\n正文",
        );
        assert_eq!(f.name.as_deref(), Some("a"));
        assert_eq!(f.description.as_deref(), Some("一句话"));
        assert_eq!(f.kind.as_deref(), Some("project"));
    }

    #[test]
    fn index_links_and_keys() {
        let idx = "# Memory Index\n\n- [改代码前先讲方案](plan.md) — 先说方案\n- [外链](https://x/y.md)\n";
        assert_eq!(
            parse_index(idx),
            vec![("改代码前先讲方案".into(), "plan.md".into())]
        );
        let k = make_key("claude", "a/b", "x.md");
        assert_eq!(parse_key(&k), Some(("claude", "a/b", "x.md")));
        assert_eq!(parse_key("claude||../x.md"), None, "文件名里不能带路径");
    }

    #[test]
    fn scan_lists_all_with_index_first_and_dedups_instructions() {
        let base = tmpdir("scan");
        let root = base.join("proj");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("CLAUDE.md"), "# 说明").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink("CLAUDE.md", root.join("AGENTS.md")).unwrap();
        let mem = base.join("mem");
        fs::create_dir_all(&mem).unwrap();
        fs::write(mem.join("MEMORY.md"), "- [甲](a.md) — x\n").unwrap();
        fs::write(mem.join("a.md"), "---\nname: a\ntype: feedback\n---\nv1").unwrap();
        fs::write(
            mem.join("b.md"),
            "---\nname: b\ndescription: 一句话\n---\n新",
        )
        .unwrap();
        let dirs = vec![MemDir {
            workdir: String::new(),
            dir: mem.clone(),
        }];
        let mut settings = MemorySettings::default();
        let mk = |st: &MemorySettings| {
            scan(&Input {
                project_id: "p",
                root: &root,
                settings: st,
                dirs: &dirs,
                doc_rels: &[],
                claude_home: None,
                now: 100,
            })
        };

        let s = mk(&settings);
        let got: Vec<_> = s
            .items
            .iter()
            .map(|i| (i.file.as_str(), i.title.as_str(), i.kind.as_str()))
            .collect();
        assert_eq!(
            got[0],
            ("MEMORY.md", "Memory index", "index"),
            "索引固定排第一"
        );
        assert!(
            got.contains(&("a.md", "甲", "feedback")),
            "标题取自 MEMORY.md"
        );
        assert!(got.contains(&("b.md", "b", "")));
        assert_eq!(s.sources[0].count, 2, "来源计数不含索引");
        // 软链去重只在 unix 上测（Windows 建软链要管理员权限），取值也跟着只在那边做
        #[cfg(unix)]
        let inst: Vec<_> = s
            .instructions
            .iter()
            .map(|i| (i.rel.as_str(), i.alias_of.as_deref()))
            .collect();
        #[cfg(unix)]
        assert_eq!(
            inst,
            vec![("AGENTS.md", Some("CLAUDE.md")), ("CLAUDE.md", None)]
        );

        settings.show_index = false;
        assert!(mk(&settings).items.iter().all(|i| i.file != INDEX_FILE));
    }

    #[test]
    fn search_matches_title_desc_and_body_after_frontmatter() {
        let root = tmpdir("search");
        let mem = root.join("mem");
        fs::create_dir_all(&mem).unwrap();
        fs::write(mem.join("MEMORY.md"), "- [部署流程](a.md)\n").unwrap();
        fs::write(
            mem.join("a.md"),
            "---\nname: a\ndescription: 怎么发版\n---\n先跑 CI，再推 tag 部署",
        )
        .unwrap();
        fs::write(
            mem.join("b.md"),
            "---\nname: 别的\n---\n和部署无关的一句提了部署",
        )
        .unwrap();
        let t = [SearchTarget {
            project_id: "p",
            project_name: "P",
            dirs: vec![MemDir {
                workdir: String::new(),
                dir: mem,
            }],
        }];
        let hits = search(&t, "部署", 10);
        assert_eq!(hits.len(), 2);
        assert_eq!(
            hits[0].title, "部署流程",
            "标题命中排前面，标题取自 MEMORY.md"
        );
        assert_eq!(hits[0].matched, "部署");
        assert!(
            search(&t, "description", 10).is_empty(),
            "不搜 frontmatter 的键名"
        );
        let by_desc = search(&t, "发版", 10);
        assert_eq!(
            (by_desc[0].matched.as_str(), by_desc[0].after.as_str()),
            ("", "怎么发版")
        );
    }
}

/// 真实语料实测（默认 ignored）：
/// `READOUT_MEMORY_ROOT=~/code/x cargo test --lib memory::real -- --ignored --nocapture`
#[cfg(test)]
mod real {
    use super::*;

    #[test]
    #[ignore]
    fn real_memory_scan() {
        let Some(root) = std::env::var_os("READOUT_MEMORY_ROOT") else {
            return;
        };
        let root = dunce::canonicalize(root).unwrap();
        let st = MemorySettings::default();
        let pd = claude_projects_dir(None).unwrap();
        let t = std::time::Instant::now();
        let dirs = claude_dirs(&pd, &root, true, false);
        let input = Input {
            project_id: "real",
            root: &root,
            settings: &st,
            dirs: &dirs,
            doc_rels: &[],
            claude_home: None,
            now: crate::config::now_ts(),
        };
        let s = scan(&input);
        println!("用时 {:?}", t.elapsed());
        for src in &s.sources {
            println!("来源 {:?} {} 条 {}", src.workdir, src.count, src.dir);
        }
        println!("条目 {}", s.items.len());
        for i in &s.instructions {
            println!("说明 {} {:?} alias={:?}", i.rel, i.agents, i.alias_of);
        }
    }
}
