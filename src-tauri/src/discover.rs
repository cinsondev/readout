//! 自动发现「文档簇」—— 一个目录里值得单独挂载的那些子目录。
//!
//! **定位**：这是空间管理页里「拆分挂载」的按需工具，不是挂载的主路径。
//! 主路径是直接挂父目录 —— 挂 `my-note` 一个根，树视图天然按 `frontend/landing`、
//! `skill` 分层，什么都不会漏。只有当用户明确想把一个 monorepo 拆成几个并列工程时，
//! 才需要这里算一算哪些子目录值得单独成一项。
//!
//! 之前还有一条「盯着已挂载工程的邻居、主动提示漏挂」的逻辑，已经去掉：
//! 它每次启动和每次添加工程都要遍历所有父目录，而「挂父目录」这条路根本不会漏。
//!
//! **划簇规则**：列出目标目录下所有一级子目录作为候选簇，不再递归下钻、
//! 不设文档数门槛 —— 空目录也可以挂（用户可能就是想先占个位）。
//! 想拆更细的，让用户进到那一层再拆一次。

use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

use serde::Serialize;

use crate::config::Config;
use crate::project;
use crate::scan;

/// 遍历预算。用户在对话框里选到 `~` 这种大筐时，到点就停并如实报「不完整」，
/// 而不是把整个家目录走完。正常工程目录远用不到这个上限。
const BUDGET: Duration = Duration::from_secs(4);

/// 一个候选文档簇。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cluster {
    /// 相对被扫目录的路径；空串 = 被扫目录本身。
    pub rel: String,
    /// 绝对路径。挂载时原样回传，也用于展示 —— 用户得知道挂的到底是哪个目录。
    pub path: String,
    /// 建议的工程名，规则与手动挂载一致（`docs` 会取上级目录名）。
    pub name: String,
    /// 子树里的文档篇数。
    pub count: usize,
    /// 子树里最近一次改动。排序用 —— 刚写的东西最该被挂上。
    pub last_mtime: i64,
    /// 这个目录已经挂载过了（路径完全相同）。
    pub mounted: bool,
    /// 这个目录落在某个已挂载工程内部，那个工程已经覆盖了它，不必再挂。
    pub covered: bool,
    /// 已挂载的某个工程在这个簇内部。挂它会把那些工程吸收掉（见 `project::add_many`）。
    pub overlaps: bool,
}

/// 一次发现的结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Discovery {
    pub clusters: Vec<Cluster>,
    /// 遍历预算耗尽，候选只反映了走到的那部分。
    pub truncated: bool,
}

/// 一个一级子目录的统计中间量。
#[derive(Default)]
struct Stat {
    /// 子树文档总数。
    subtree: usize,
    last_mtime: i64,
}

/// 扫描 `root`，给出值得挂载的候选簇。
///
/// 第一项永远是「整个目录」，让「我就想整个挂」这条路留着；其余是拆出来的簇。
pub fn discover(root: &Path, cfg: &Config) -> Discovery {
    // 先解软链：配置里存的是 canonical 路径（见 project::normalize_dir），
    // 不在这里对齐的话「已挂载」判定会漏 —— macOS 的 /var 就是指向 /private/var 的软链，
    // 同一个目录会得出两个不同的字符串。
    let root = &dunce::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let excludes = cfg.settings.exclude_dirs.clone();
    let (files, truncated) =
        scan::collect_within(root, &excludes, cfg.settings.use_gitignore, Some(BUDGET));

    // 直接读一级子目录作为候选 —— 不从扫描结果反推，这样空目录也能列出来
    let mut groups: HashMap<String, Stat> = HashMap::new();
    if let Ok(rd) = std::fs::read_dir(root) {
        for e in rd.flatten() {
            if e.file_type().is_ok_and(|t| t.is_dir()) {
                let name = e.file_name().to_string_lossy().to_string();
                // 与扫描一致的排除规则：跳过 . 开头与配置里的排除目录
                if name.starts_with('.') || excludes.iter().any(|x| x == &name) {
                    continue;
                }
                groups.insert(name, Stat::default());
            }
        }
    }

    let mut total = 0usize;
    let mut total_mtime = 0i64;

    for (rel, mtime, _) in &files {
        total += 1;
        total_mtime = total_mtime.max(*mtime);

        // 直接在根目录下的文档归「整个目录」，不参与一级拆分
        let Some((seg, _)) = rel.split_once('/') else {
            continue;
        };
        if let Some(e) = groups.get_mut(seg) {
            e.subtree += 1;
            e.last_mtime = e.last_mtime.max(*mtime);
        }
    }

    let mut out: Vec<Cluster> = Vec::new();
    // 「整个目录」永远给一项：拆得再好，也可能用户就是想整个挂
    out.push(make(root, "", total, total_mtime, cfg));

    for (seg, st) in &groups {
        out.push(make(root, seg, st.subtree, st.last_mtime, cfg));
    }

    // 可挂的排前面，其次按最近改动 —— 刚长出来的东西最需要被看见。
    // 「整个目录」那项固定留在首位，不参与排序。
    let head = out.remove(0);
    out.sort_by(|a, b| {
        (a.mounted || a.covered)
            .cmp(&(b.mounted || b.covered))
            .then_with(|| b.last_mtime.cmp(&a.last_mtime))
    });
    out.insert(0, head);
    Discovery {
        clusters: out,
        truncated,
    }
}

fn make(root: &Path, rel: &str, count: usize, last_mtime: i64, cfg: &Config) -> Cluster {
    let abs = if rel.is_empty() {
        root.to_path_buf()
    } else {
        root.join(rel)
    };
    let mounted = cfg.projects.iter().any(|p| p.path == abs);
    let covered = !mounted && project::covering(cfg, &abs, None).is_some();
    // 已挂载的工程落在这个簇内部：挂上去会把它们吸收掉
    let overlaps = !mounted && cfg.projects.iter().any(|p| p.path.starts_with(&abs));

    Cluster {
        rel: rel.to_string(),
        path: abs.to_string_lossy().to_string(),
        name: project::infer_name(&abs),
        count,
        last_mtime,
        mounted,
        covered,
        overlaps,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn touch(p: &Path) {
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, "# t\n").unwrap();
    }

    /// 用一棵仿真的 monorepo 验证划簇：
    /// 只拆一级子目录、不设文档门槛（空目录也列出来）、不下钻。
    #[test]
    fn splits_monorepo_into_meaningful_clusters() {
        let root = std::env::temp_dir().join(format!("readout-disc-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);

        // docs/ 自己有文档 → 成簇
        for i in 0..4 {
            touch(&root.join(format!("docs/d{i}.md")));
        }
        // frontend/ 自己没文档，但有一级子目录里的文档 → 整个成簇，不下钻
        for i in 0..3 {
            touch(&root.join(format!("frontend/app/docs/a{i}.md")));
        }
        touch(&root.join("frontend/app/README.md"));
        for i in 0..5 {
            touch(&root.join(format!("frontend/admin/x{i}.md")));
        }
        // 只有 1 篇 → 现在也列出来（无门槛）
        touch(&root.join("tiny/only.md"));
        // 空目录 → 也列出来
        fs::create_dir_all(root.join("empty")).unwrap();
        touch(&root.join("README.md"));

        let cfg = Config::default();
        let got = discover(&root, &cfg);
        assert!(!got.truncated);
        let got = got.clusters;
        let rels: Vec<&str> = got.iter().map(|c| c.rel.as_str()).collect();

        assert_eq!(rels[0], "", "第一项永远是「整个目录」");
        assert_eq!(got[0].count, 15, "整个目录应统计全部文档");

        assert!(rels.contains(&"docs"), "自己有文档的目录整个成簇");
        assert!(
            rels.contains(&"frontend"),
            "一级目录 frontend 应成簇，实际得到 {rels:?}"
        );
        assert!(
            !rels.contains(&"frontend/app") && !rels.contains(&"frontend/admin"),
            "只拆一级、不下钻，实际得到 {rels:?}"
        );
        assert!(rels.contains(&"tiny"), "不足 3 篇的目录也列出来");
        assert!(rels.contains(&"empty"), "空目录也列出来");
        assert!(
            !rels.contains(&"frontend/app/docs"),
            "入选目录的后代不再单列"
        );

        let fe = got.iter().find(|c| c.rel == "frontend").unwrap();
        assert_eq!(fe.count, 9, "簇的篇数应含子树");
        let empty = got.iter().find(|c| c.rel == "empty").unwrap();
        assert_eq!(empty.count, 0, "空目录篇数为 0");

        fs::remove_dir_all(&root).unwrap();
    }

    /// 已挂载 / 被覆盖 / 会吸收的目录都要标出来，否则用户会重复挂一遍。
    #[test]
    fn marks_mounted_covered_and_overlapping() {
        let root = std::env::temp_dir().join(format!("readout-disc2-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        for i in 0..4 {
            touch(&root.join(format!("docs/d{i}.md")));
            touch(&root.join(format!("api/a{i}.md")));
            touch(&root.join(format!("api/v2/b{i}.md")));
        }

        let mut cfg = Config::default();
        let s = crate::space::add(&mut cfg, "S").unwrap();
        crate::project::add(&mut cfg, &s.id, root.join("docs").to_str().unwrap(), None).unwrap();

        let got = discover(&root, &cfg).clusters;
        let docs = got.iter().find(|c| c.rel == "docs").unwrap();
        let api = got.iter().find(|c| c.rel == "api").unwrap();
        let whole = &got[0];

        assert!(docs.mounted, "已挂载的簇要标出来");
        assert!(!api.mounted && !api.covered);
        assert!(whole.overlaps, "整个目录包含已挂载的 docs，应标为会吸收");
        // 未挂载的排在已挂载之前
        let pos_api = got.iter().position(|c| c.rel == "api").unwrap();
        let pos_docs = got.iter().position(|c| c.rel == "docs").unwrap();
        assert!(pos_api < pos_docs, "未挂载的应排在前面");

        // 挂了 api 之后，它的子目录就是「被覆盖」
        crate::project::add(&mut cfg, &s.id, root.join("api").to_str().unwrap(), None).unwrap();
        let got = discover(&root.join("api"), &cfg).clusters;
        assert!(got[0].mounted);

        fs::remove_dir_all(&root).unwrap();
    }
}

/// 真实目录上的划簇结果与耗时，默认 ignored。
/// 换规则后跑一次，看输出是否还像「人会怎么分」。
///
/// ```sh
/// READOUT_DISCOVER_DIR=~/code/some-monorepo \
///   cargo test --lib discover_real -- --ignored --nocapture
/// ```
#[cfg(test)]
mod real {
    use super::*;

    #[test]
    #[ignore]
    fn discover_real() {
        let Some(dir) = std::env::var_os("READOUT_DISCOVER_DIR") else {
            eprintln!("设置 READOUT_DISCOVER_DIR 后再跑");
            return;
        };
        let root = crate::project::expand_tilde(&dir.to_string_lossy());
        let t = std::time::Instant::now();
        let got = discover(&root, &Config::default());
        eprintln!(
            "{} → {} 个候选，耗时 {:?}{}",
            root.display(),
            got.clusters.len(),
            t.elapsed(),
            if got.truncated {
                "（预算耗尽，不完整）"
            } else {
                ""
            }
        );
        for c in &got.clusters {
            eprintln!(
                "  {:>5} 篇  {:<44} {}",
                c.count,
                if c.rel.is_empty() {
                    "（整个目录）"
                } else {
                    &c.rel
                },
                c.name
            );
        }
    }
}
