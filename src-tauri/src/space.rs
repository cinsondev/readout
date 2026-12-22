//! 空间的增删改排序。纯配置层操作，不碰磁盘上的文档。
//!
//! 空间是工程的唯一归属者，所以「删空间」必须连带处理组内工程 ——
//! 这里选择一并移除（只是取消挂载，不动用户磁盘上的任何文件），
//! 而不是把它们丢进某个隐形的「未分组」，那样会积出一堆用户看不见的残留。

use crate::bail;
use crate::config::{now_ts, Config, Space};
use crate::error::Result;

/// 名称长度上限。列表里一行放得下，也挡住误粘贴整段文本。
const MAX_NAME: usize = 60;

fn new_id() -> String {
    format!("s_{}", &uuid::Uuid::new_v4().simple().to_string()[..8])
}

/// 空间名去重：`研究` 已占用 → `研究 2`。`skip_id` 用于重命名（自己不算冲突）。
fn dedupe_name(cfg: &Config, want: &str, skip_id: Option<&str>) -> String {
    let taken = |n: &str| {
        cfg.spaces
            .iter()
            .any(|s| s.name == n && Some(s.id.as_str()) != skip_id)
    };
    if !taken(want) {
        return want.to_string();
    }
    for i in 2..1000 {
        let cand = format!("{want} {i}");
        if !taken(&cand) {
            return cand;
        }
    }
    format!("{want} {}", now_ts())
}

fn clean_name(name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() {
        bail!("The space name can’t be empty" | "空间名不能为空");
    }
    if name.chars().count() > MAX_NAME {
        bail!(
            "The space name can have at most {MAX_NAME} characters" | "空间名最长 {MAX_NAME} 个字"
        );
    }
    Ok(name.to_string())
}

/// 新建空间。空间没有颜色字段：标识色由前端按 id 哈希出来，这里只管名字。
pub fn add(cfg: &mut Config, name: &str) -> Result<Space> {
    let want = clean_name(name)?;
    let space = Space {
        id: new_id(),
        name: dedupe_name(cfg, &want, None),
        created_at: now_ts(),
    };
    cfg.spaces.push(space.clone());
    Ok(space)
}

/// 删除空间，连带移除组内工程，返回被移除的工程 id ——
/// 调用方据此作废扫描缓存。
pub fn remove(cfg: &mut Config, id: &str) -> Result<Vec<String>> {
    if cfg.space(id).is_none() {
        bail!("Space not found: {id}" | "空间不存在：{id}");
    }
    // 没有空间时栏 1 无处可挂工程，界面得为「零空间」再备一套引导，不值得
    if cfg.spaces.len() <= 1 {
        bail!("At least one space is required" | "至少要保留一个空间");
    }
    cfg.spaces.retain(|s| s.id != id);

    let doomed: Vec<String> = cfg.projects_in(id).iter().map(|p| p.id.clone()).collect();
    cfg.projects.retain(|p| p.space_id != id);

    // 清掉这些工程的 UI 残留，避免配置文件里越积越多
    for pid in &doomed {
        cfg.ui_state.forget_project(pid);
        if cfg.ui_state.last_project_id.as_deref() == Some(pid.as_str()) {
            cfg.ui_state.last_project_id = None;
        }
    }
    if cfg.ui_state.last_space_id.as_deref() == Some(id) {
        cfg.ui_state.last_space_id = None;
    }
    Ok(doomed)
}

/// 部分更新：每个字段可选，只覆盖传了的（对应前端的就地改名）。
#[derive(Debug, Default)]
pub struct Patch {
    pub name: Option<String>,
}

pub fn update(cfg: &mut Config, id: &str, patch: Patch) -> Result<Space> {
    // 去重要看全表，所以先算好再拿可变借用
    let name = match &patch.name {
        Some(n) => Some(dedupe_name(cfg, &clean_name(n)?, Some(id))),
        None => None,
    };

    match cfg.space_mut(id) {
        None => bail!("Space not found: {id}" | "空间不存在：{id}"),
        Some(s) => {
            if let Some(n) = name {
                s.name = n;
            }
            Ok(s.clone())
        }
    }
}

/// 拖拽排序：前端结束拖拽后整体回传 id 顺序。
/// 只按传入顺序重排已知 id，漏传的追加在尾部（防止前端 bug 导致空间消失）。
pub fn reorder(cfg: &mut Config, ids: &[String]) -> Result<()> {
    let mut rest: Vec<Space> = cfg.spaces.clone();
    let mut ordered: Vec<Space> = Vec::with_capacity(rest.len());
    for id in ids {
        if let Some(pos) = rest.iter().position(|s| &s.id == id) {
            ordered.push(rest.remove(pos));
        }
    }
    ordered.extend(rest);
    cfg.spaces = ordered;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn add_dedupes_name() {
        let mut cfg = Config::default();
        let a = add(&mut cfg, "研究").unwrap();
        let b = add(&mut cfg, " 研究 ").unwrap();
        assert_eq!(a.name, "研究");
        assert_eq!(b.name, "研究 2", "同名空间应自动加序号");
        assert!(add(&mut cfg, "   ").is_err());
    }

    #[test]
    fn remove_takes_projects_with_it() {
        let mut cfg = Config::default();
        let s = add(&mut cfg, "空间").unwrap();
        let other = add(&mut cfg, "另一个").unwrap();
        cfg.projects.push(crate::config::Project {
            id: "p1".into(),
            space_id: s.id.clone(),
            name: "p1".into(),
            path: "/tmp".into(),
            exclude_dirs: vec![],
            color: String::new(),
            divider: false,
            divider_label: None,
            added_at: 0,
        });
        cfg.projects.push(crate::config::Project {
            id: "p2".into(),
            space_id: other.id.clone(),
            name: "p2".into(),
            path: "/tmp/b".into(),
            exclude_dirs: vec![],
            color: String::new(),
            divider: false,
            divider_label: None,
            added_at: 0,
        });
        cfg.ui_state.expanded_dirs.insert("p1".into(), vec![]);

        let removed = remove(&mut cfg, &s.id).unwrap();
        assert_eq!(removed, vec!["p1".to_string()]);
        assert_eq!(cfg.projects.len(), 1, "别的空间的工程不受影响");
        assert!(!cfg.ui_state.expanded_dirs.contains_key("p1"));
        assert!(remove(&mut cfg, &s.id).is_err(), "删两次应当报错");
        assert!(remove(&mut cfg, &other.id).is_err(), "最后一个空间不能删");
        assert_eq!(cfg.spaces.len(), 1);
    }

    #[test]
    fn update_changes_name() {
        let mut cfg = Config::default();
        let s = add(&mut cfg, "空间").unwrap();
        let ok = update(
            &mut cfg,
            &s.id,
            Patch {
                name: Some("改名了".into()),
            },
        )
        .unwrap();
        assert_eq!(ok.name, "改名了");
    }
}
