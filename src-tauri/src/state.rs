//! 全局应用状态。所有命令通过 `State<AppState>` 拿到它。
//!
//! 配置用 `RwLock` 包住，写操作统一走 `update()` —— 改完立刻落盘，
//! 避免出现「内存改了但没存」的窗口期（桌面应用随时可能被强退）。

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use parking_lot::RwLock;

use crate::config::Config;
use crate::error::Result;
use crate::index::Index;
use crate::opened::{self, OpenTarget};

pub struct AppState {
    config_path: PathBuf,
    config: RwLock<Config>,
    /// 扫描结果缓存，按项目 id。
    pub index: Index,
    /// 从系统「打开方式」进来、又不属于任何工程的文件所在目录，按临时 id 索引。
    /// 只存内存：它们不是挂载，退出即忘。
    externals: RwLock<HashMap<String, PathBuf>>,
}

impl AppState {
    pub fn new(config_path: PathBuf) -> Self {
        let config = Config::load(&config_path);
        Self {
            config_path,
            config: RwLock::new(config),
            index: Index::default(),
            externals: RwLock::new(HashMap::new()),
        }
    }

    /// 某个 id 对应的根目录：先查已挂载工程，再查临时根。
    /// 所有 `(project_id, rel)` 形式的命令都从这里取根，临时文档才能复用整条读取链路。
    pub fn root_of(&self, id: &str) -> Option<PathBuf> {
        self.with_config(|cfg| cfg.project(id).map(|p| p.path.clone()))
            .or_else(|| self.externals.read().get(id).cloned())
    }

    /// 全部可落脚的根（工程 + 临时根），链接解析用。
    pub fn roots(&self) -> Vec<(String, PathBuf)> {
        let mut out = self.mounted();
        out.extend(
            self.externals
                .read()
                .iter()
                .map(|(k, v)| (k.clone(), v.clone())),
        );
        out
    }

    /// 系统要求打开的一个文件：翻译成前端坐标。不属于任何工程的会登记临时根。
    pub fn classify_open(&self, path: &Path) -> Result<OpenTarget> {
        let mounted = self.mounted();
        opened::classify(&mounted, &mut self.externals.write(), path)
    }

    /// 已挂载工程的 `(id, 根目录)`，不含临时根。
    fn mounted(&self) -> Vec<(String, PathBuf)> {
        self.with_config(|cfg| {
            cfg.projects
                .iter()
                .map(|p| (p.id.clone(), p.path.clone()))
                .collect()
        })
    }

    /// 只读访问，返回快照（配置很小，clone 成本可忽略，
    /// 换来的是调用方不用持锁，杜绝跨 await 持锁的死锁风险）。
    pub fn config(&self) -> Config {
        self.config.read().clone()
    }

    /// 读某个字段，避免整体 clone。
    pub fn with_config<T>(&self, f: impl FnOnce(&Config) -> T) -> T {
        f(&self.config.read())
    }

    /// 改配置并立即落盘。闭包返回值透传给调用方（比如新建的 Project）。
    /// 落盘失败会回滚内存状态，保证「内存 = 磁盘」这个不变量。
    pub fn update<T>(&self, f: impl FnOnce(&mut Config) -> Result<T>) -> Result<T> {
        let mut guard = self.config.write();
        let backup = guard.clone();
        let out = match f(&mut guard) {
            Ok(v) => v,
            Err(e) => {
                *guard = backup;
                return Err(e);
            }
        };
        if let Err(e) = guard.save(&self.config_path) {
            *guard = backup;
            return Err(e);
        }
        Ok(out)
    }
}
