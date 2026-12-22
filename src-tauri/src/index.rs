//! 扫描结果缓存。
//!
//! 切项目是高频操作，每次重扫几百个文件既慢又费电。缓存按项目 id 存。
//!
//! **没有文件监听，靠年龄过期。** 之前用 notify 监听全部工程根来作废缓存，
//! 代价是注册监听时要把 node_modules / .venv 连同软链整棵走一遍，
//! 冷启动因此卡上几十秒。阅读器对「改完 400ms 内刷新」没有需求，
//! 「切回窗口时是新的」就够了：前端在窗口获焦 / 切工程时强制重扫当前工程，
//! 其余工程（搜索会碰到）超过 `MAX_AGE` 才重扫一次。
//! 一次扫描只看 markdown 且跳过依赖目录，几百篇也只要几十毫秒，比监听便宜几个量级。

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use dashmap::DashMap;

use crate::scan::{self, ScanResult};

/// 非强制读取时缓存的最长年龄。搜索走这条路，
/// 20 秒内的陈旧结果对它无关紧要，当前工程则总是由前端强制刷新。
const MAX_AGE: Duration = Duration::from_secs(20);

#[derive(Default)]
pub struct Index {
    cache: DashMap<String, (Instant, Arc<ScanResult>)>,
}

impl Index {
    /// 取扫描结果。`force` 为真或缓存超过 `MAX_AGE` 才真的去扫，扫完覆盖缓存。
    pub fn get_or_scan(
        &self,
        project_id: &str,
        root: &Path,
        root_name: &str,
        excludes: &[String],
        use_gitignore: bool,
        force: bool,
    ) -> Arc<ScanResult> {
        if !force {
            if let Some(hit) = self.cache.get(project_id) {
                let (at, result) = hit.value();
                if at.elapsed() < MAX_AGE {
                    return result.clone();
                }
            }
        }
        let result = Arc::new(scan::scan(root, root_name, excludes, use_gitignore));
        self.cache
            .insert(project_id.to_string(), (Instant::now(), result.clone()));
        result
    }

    /// 只拿缓存，不触发扫描，也不看年龄。标注列表要的只是文档标题这种几乎不变的信息，
    /// 为它把整个空间的工程重扫一遍不值得；没缓存的调用方自己退到文件名。
    pub fn cached(&self, project_id: &str) -> Option<Arc<ScanResult>> {
        self.cache.get(project_id).map(|hit| hit.value().1.clone())
    }

    pub fn invalidate(&self, project_id: &str) {
        self.cache.remove(project_id);
    }

    /// 全部作废。排除规则这类全局设置一变，每个工程「哪些算文档」都可能不同。
    pub fn invalidate_all(&self) {
        self.cache.clear();
    }
}
