//! 端到端链路测试：建空间 → 添加工程 → 扫描 → 搜索 → 读取 → 配置往返。
//!
//! 这些是 Tauri 命令背后的全部业务逻辑，命令层本身只是薄薄一层参数转发，
//! 所以这里跑通就等于整条链路跑通，不必为了测试去起 webview。

#![cfg(test)]

use std::fs;
use std::path::{Path, PathBuf};

use crate::config::{Config, OpenTab, CONFIG_VERSION, DEFAULT_SPACE_ID};
use crate::index::Index;
use crate::project::AddManyResult;
use crate::search::{Fields, Scope};
use crate::state::AppState;
use crate::{project, scan, search, space};

fn fixture(tag: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("readout-e2e-{tag}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(root.join("design/db")).unwrap();
    fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
    fs::create_dir_all(root.join(".git")).unwrap();

    fs::write(root.join("README.md"), "# 项目说明\n\n这是入口文档。\n").unwrap();
    fs::write(
        root.join("design/架构设计.md"),
        "---\ntitle: 系统架构\n---\n\n# 会被 front matter 覆盖\n\n服务通过网关做统一鉴权，网关再转发到业务域。\n",
    )
    .unwrap();
    fs::write(
        root.join("design/db/ER 图.md"),
        "# 数据模型\n\n用户表与会话表通过 user_id 关联。\n",
    )
    .unwrap();
    // 这两个必须被排除
    fs::write(
        root.join("node_modules/pkg/README.md"),
        "# 第三方\n\n网关\n",
    )
    .unwrap();
    fs::write(root.join(".git/notes.md"), "# 隐藏\n\n网关\n").unwrap();
    root
}

/// 建一个空间并返回它的 id。工程必须先有空间才能挂载。
fn one_space(cfg: &mut Config) -> String {
    space::add(cfg, "测试空间").unwrap().id
}

#[test]
fn add_scan_search_read_roundtrip() {
    let root = fixture("main");
    let mut cfg = Config::default();
    let sid = one_space(&mut cfg);

    // 1) 添加工程：名称从路径推断，路径被 canonicalize
    let proj = project::add(&mut cfg, &sid, root.to_str().unwrap(), None).unwrap();
    assert_eq!(cfg.projects.len(), 1);
    assert_eq!(proj.space_id, sid);
    assert!(proj.path.is_absolute());

    // 重复挂载同一路径必须被拒绝
    assert!(project::add(&mut cfg, &sid, root.to_str().unwrap(), None).is_err());
    // 挂到不存在的空间也要被拒绝
    assert!(project::add(&mut cfg, "s_nope", root.to_str().unwrap(), None).is_err());

    // 2) 扫描：排除目录不进，入口被识别，标题按 front matter > H1 > 文件名
    let index = Index::default();
    let excludes = cfg.effective_excludes(&proj.id);
    let result = index.get_or_scan(&proj.id, &proj.path, &proj.name, &excludes, false, false);

    assert_eq!(result.flat.len(), 3, "隐藏目录与 node_modules 应被跳过");
    assert_eq!(result.entry.as_deref(), Some("README.md"));

    let titles: Vec<&str> = result.flat.iter().map(|d| d.title.as_str()).collect();
    assert!(titles.contains(&"系统架构"), "front matter 的 title 优先");
    assert!(titles.contains(&"数据模型"));

    // 树结构：design 目录下有 1 篇 + 1 个子目录
    assert_eq!(result.tree.dirs.len(), 1);
    let design = &result.tree.dirs[0];
    assert_eq!(design.name, "design");
    assert_eq!(design.files.len(), 1);
    assert_eq!(design.dirs[0].rel, "design/db");

    // 3) 搜索：命中正文，且不会搜到被排除目录里的同词
    let hits = search::search(&cfg, &index, "网关", Scope::default(), Fields::all(), 20);
    assert_eq!(hits.len(), 1, "node_modules / .git 里的「网关」不应出现");
    let hit = &hits[0];
    assert_eq!(hit.rel, "design/架构设计.md");
    assert_eq!(hit.matched, "网关");
    assert!(hit.line > 0);
    assert!(hit.after.contains("做统一鉴权"), "片段应含命中后的上下文");

    // 标题命中排在正文命中之前
    let hits = search::search(
        &cfg,
        &index,
        "数据模型",
        Scope::default(),
        Fields::all(),
        20,
    );
    assert_eq!(hits[0].rel, "design/db/ER 图.md");

    // 空查询不返回结果
    assert!(search::search(&cfg, &index, "   ", Scope::default(), Fields::all(), 20).is_empty());

    // 4) 读取：路径校验通过后能读到内容
    let full = scan::resolve_in_root(&proj.path, "design/db/ER 图.md").unwrap();
    let text = fs::read_to_string(&full).unwrap();
    assert!(text.contains("user_id"));

    // 越界读取必须被拒
    assert!(scan::resolve_in_root(&proj.path, "../../../etc/passwd").is_err());

    fs::remove_dir_all(&root).unwrap();
}

/// 搜索范围：空间是「当前上下文」，别的空间的文档不该混进结果。
#[test]
fn search_scope_respects_space_boundary() {
    let a_root = fixture("scope-a");
    let b_root = fixture("scope-b");
    let mut cfg = Config::default();
    let a = space::add(&mut cfg, "空间 A").unwrap().id;
    let b = space::add(&mut cfg, "空间 B").unwrap().id;

    let pa = project::add(&mut cfg, &a, a_root.to_str().unwrap(), None).unwrap();
    let pb = project::add(&mut cfg, &b, b_root.to_str().unwrap(), None).unwrap();
    let index = Index::default();

    // 全局搜：两个工程各命中一次
    let all = search::search(&cfg, &index, "网关", Scope::default(), Fields::all(), 20);
    assert_eq!(all.len(), 2);

    // 限定空间 A：只剩 A 里的工程
    let only_a = search::search(
        &cfg,
        &index,
        "网关",
        Scope {
            space_id: Some(&a),
            ..Default::default()
        },
        Fields::all(),
        20,
    );
    assert_eq!(only_a.len(), 1);
    assert_eq!(only_a[0].project_id, pa.id);

    // 限定工程时，工程优先于空间（即便传了对不上的空间）
    let only_pb = search::search(
        &cfg,
        &index,
        "网关",
        Scope {
            project_id: Some(&pb.id),
            space_id: Some(&a),
        },
        Fields::all(),
        20,
    );
    assert_eq!(only_pb.len(), 1);
    assert_eq!(only_pb[0].project_id, pb.id);

    fs::remove_dir_all(&a_root).unwrap();
    fs::remove_dir_all(&b_root).unwrap();
}

#[test]
fn config_survives_save_and_load() {
    let root = fixture("cfg");
    let dir = std::env::temp_dir().join(format!("readout-cfgdir-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let path = dir.join("config.json");

    let mut cfg = Config::default();
    let sid = one_space(&mut cfg);
    let p = project::add(
        &mut cfg,
        &sid,
        root.to_str().unwrap(),
        Some("我的文档".into()),
    )
    .unwrap();
    cfg.ui_state.last_space_id = Some(sid.clone());
    cfg.ui_state.last_project_id = Some(p.id.clone());
    cfg.ui_state
        .expanded_dirs
        .insert(p.id.clone(), vec!["design".into()]);
    cfg.settings.theme = "dark".into();
    cfg.save(&path).unwrap();

    let back = Config::load(&path);
    assert_eq!(back.spaces.len(), 1);
    assert_eq!(back.spaces[0].name, "测试空间");
    assert_eq!(back.projects.len(), 1);
    assert_eq!(back.projects[0].name, "我的文档");
    assert_eq!(back.projects[0].space_id, sid);
    assert_eq!(back.projects[0].path, p.path);
    assert_eq!(back.settings.theme, "dark");
    assert_eq!(back.ui_state.last_space_id.as_deref(), Some(sid.as_str()));
    assert_eq!(
        back.ui_state.expanded_dirs[&p.id],
        vec!["design".to_string()]
    );

    // 损坏的配置不应让应用起不来，而是退回默认值
    fs::write(&path, "{ 这不是 json").unwrap();
    let recovered = Config::load(&path);
    assert!(recovered.projects.is_empty());
    assert_eq!(recovered.spaces.len(), 1, "退回默认值也要带上默认空间");
    assert!(
        path.with_extension("json.bak").exists(),
        "损坏的配置应被备份"
    );

    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&dir).unwrap();
}

/// 首次启动（没有配置文件）就有一个默认空间，新用户直接添加工程，不必先建空间。
#[test]
fn fresh_install_has_default_space() {
    let dir = std::env::temp_dir().join(format!("readout-fresh-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let path = dir.join("config.json");

    let cfg = Config::load(&path);
    assert_eq!(cfg.spaces.len(), 1);
    assert_eq!(cfg.spaces[0].id, DEFAULT_SPACE_ID);
    assert!(path.exists(), "默认空间应已落盘");
    assert_eq!(Config::load(&path).spaces.len(), 1, "再读不应重复补空间");

    fs::remove_dir_all(&dir).unwrap();
}

/// v1 老配置（没有 spaces、工程也没有 spaceId）升级后，
/// 全部工程应落进一个默认空间，且升级结果就地回写，用户不必重新挂载。
#[test]
fn migrates_v1_config_into_default_space() {
    let dir = std::env::temp_dir().join(format!("readout-mig-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("config.json");

    fs::write(
        &path,
        r#"{
          "version": 1,
          "projects": [
            { "id": "p_old", "name": "旧工程", "path": "/tmp", "excludeDirs": [], "addedAt": 1 }
          ],
          "settings": { "theme": "dark" },
          "uiState": { "lastProjectId": "p_old" }
        }"#,
    )
    .unwrap();

    let cfg = Config::load(&path);
    assert_eq!(cfg.version, CONFIG_VERSION);
    assert_eq!(cfg.spaces.len(), 1);
    assert_eq!(cfg.spaces[0].id, DEFAULT_SPACE_ID);
    assert_eq!(cfg.projects[0].space_id, DEFAULT_SPACE_ID);
    assert_eq!(cfg.settings.theme, "dark", "迁移不该丢掉别的设置");
    assert_eq!(cfg.ui_state.last_project_id.as_deref(), Some("p_old"));

    // 迁移结果已回写：再读一次不应再触发迁移（默认空间只有一个）
    let again = Config::load(&path);
    assert_eq!(again.spaces.len(), 1);
    let raw = fs::read_to_string(&path).unwrap();
    assert!(
        raw.contains(&format!("\"version\": {CONFIG_VERSION}")),
        "升级后的版本号应已落盘"
    );

    fs::remove_dir_all(&dir).unwrap();
}

/// 多标签之前只记一篇 lastDocRel：升级后它变成唯一的标签，且旧字段不再落盘。
#[test]
fn migrates_last_doc_into_a_tab() {
    let dir = std::env::temp_dir().join(format!("readout-tabmig-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("config.json");

    fs::write(
        &path,
        r#"{
          "version": 2,
          "spaces": [{ "id": "s1", "name": "S" }],
          "projects": [
            { "id": "p1", "spaceId": "s1", "name": "P", "path": "/tmp", "excludeDirs": [], "addedAt": 1 }
          ],
          "uiState": { "lastProjectId": "p1", "lastDocRel": "docs/a.md" }
        }"#,
    )
    .unwrap();

    let cfg = Config::load(&path);
    assert_eq!(
        cfg.ui_state.tabs,
        vec![OpenTab {
            project_id: "p1".into(),
            rel: "docs/a.md".into(),
            title: String::new(),
            preview: false,
            memory: false,
        }]
    );
    let raw = fs::read_to_string(&path).unwrap();
    assert!(!raw.contains("lastDocRel"), "旧字段迁移后不该再写回去");
    assert_eq!(Config::load(&path).ui_state.tabs.len(), 1);

    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn remove_project_cleans_ui_state() {
    let root = fixture("rm");
    let mut cfg = Config::default();
    let sid = one_space(&mut cfg);
    let p = project::add(&mut cfg, &sid, root.to_str().unwrap(), None).unwrap();
    cfg.ui_state.last_project_id = Some(p.id.clone());
    cfg.ui_state.tabs = vec![OpenTab {
        project_id: p.id.clone(),
        rel: "README.md".into(),
        title: String::new(),
        preview: false,
        memory: false,
    }];
    cfg.ui_state
        .expanded_dirs
        .insert(p.id.clone(), vec!["design".into()]);

    project::remove(&mut cfg, &p.id).unwrap();
    assert!(cfg.projects.is_empty());
    assert!(
        cfg.ui_state.last_project_id.is_none(),
        "残留的 UI 状态应一并清掉"
    );
    assert!(cfg.ui_state.tabs.is_empty(), "开在该工程上的标签应一并关掉");
    assert!(!cfg.ui_state.expanded_dirs.contains_key(&p.id));

    // 空间还在，只是空了 —— 删工程不该连带删空间
    assert_eq!(cfg.spaces.len(), 1);

    fs::remove_dir_all(&root).unwrap();
}

/// v2 配置（有空间）升级到当前版本：原有数据一个都不能丢。
#[test]
fn migrates_v2_config_keeping_existing_data() {
    let dir = std::env::temp_dir().join(format!("readout-v3mig-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("config.json");

    fs::write(
        &path,
        r#"{
          "version": 2,
          "spaces": [{ "id": "s1", "name": "空间", "createdAt": 1 }],
          "projects": [
            { "id": "p1", "spaceId": "s1", "name": "工程", "path": "/tmp", "excludeDirs": [], "color": "blue", "addedAt": 1 }
          ],
          "settings": { "editor": "code" },
          "uiState": { "lastSpaceId": "s1", "sidebarCollapsed": true }
        }"#,
    )
    .unwrap();

    let cfg = Config::load(&path);
    assert_eq!(cfg.version, 3);
    assert_eq!(cfg.projects[0].color, "blue");
    assert_eq!(cfg.settings.editor, "code");
    assert!(cfg.ui_state.sidebar_collapsed);

    fs::remove_dir_all(&dir).unwrap();
}

// ——————————————————————— 批量挂载 ———————————————————————

/// 建几个目录，各放一篇文档，返回它们共同的根。
fn dirs_with_docs(tag: &str, names: &[&str]) -> PathBuf {
    let base = std::env::temp_dir().join(format!("readout-e2e-{tag}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    for n in names {
        fs::create_dir_all(base.join(n)).unwrap();
        fs::write(base.join(n).join("README.md"), "# 说明\n").unwrap();
    }
    base
}

/// 与 `project_add_many` 命令走同一条路：在 `AppState::update` 里调 `project::add_many`。
/// 默认不并入已挂载的工程，与界面上第一次点「添加工程」时一致。
fn mount_many(state: &AppState, space_id: &str, base: &Path, names: &[&str]) -> AddManyResult {
    mount_with(state, space_id, base, names, false)
}

fn mount_with(
    state: &AppState,
    space_id: &str,
    base: &Path,
    names: &[&str],
    absorb: bool,
) -> AddManyResult {
    let paths: Vec<String> = names
        .iter()
        .map(|n| base.join(n).to_string_lossy().to_string())
        .collect();
    state
        .update(|cfg| Ok(project::add_many(cfg, space_id, &paths, absorb)))
        .unwrap()
}

fn names_of(projects: &[crate::config::Project]) -> Vec<&str> {
    projects.iter().map(|p| p.name.as_str()).collect()
}

/// 一次选中多个同级目录，每一个都要挂上并落盘。
/// 名字互为前缀的（alpha / alpha2cc）最容易被「按字符串比前缀」的范围判断误伤，专门放进来。
#[test]
fn batch_mount_takes_every_sibling() {
    let names = [
        "alpha",
        "alpha2cc",
        "gpt-image",
        "gpt-image-skill",
        "会议纪要 交接",
        "x/docs",
        "y/docs",
    ];
    let base = dirs_with_docs("many", &names);
    let cfg_path = base.join("cfg/config.json");
    let state = AppState::new(cfg_path.clone());
    let sid = state.update(|cfg| space::add(cfg, "S")).unwrap().id;

    let r = mount_many(&state, &sid, &base, &names);
    assert!(r.failed.is_empty(), "{:?}", r.failed);
    assert_eq!(
        names_of(&r.added),
        vec![
            "alpha",
            "alpha2cc",
            "gpt-image",
            "gpt-image-skill",
            "会议纪要 交接",
            "x",
            "y"
        ]
    );
    assert!(r.added.iter().all(|p| p.space_id == sid));

    // 内存与磁盘两份都是全的
    assert_eq!(state.config().projects.len(), names.len());
    assert_eq!(Config::load(&cfg_path).projects.len(), names.len());

    fs::remove_dir_all(&base).unwrap();
}

/// 一批里有挂不上的：每个都要带着目录名和原因回报，其余的照常挂上、不被连带回滚。
#[test]
fn batch_mount_reports_each_rejected_dir_and_keeps_the_rest() {
    let base = dirs_with_docs("partial", &["taken", "parent/child", "fresh", "fresh2"]);
    let cfg_path = base.join("cfg/config.json");
    let state = AppState::new(cfg_path.clone());
    let elsewhere = state.update(|cfg| space::add(cfg, "别处")).unwrap().id;
    let here = state.update(|cfg| space::add(cfg, "这里")).unwrap().id;
    assert!(mount_many(&state, &elsewhere, &base, &["taken"])
        .failed
        .is_empty());
    assert!(mount_many(&state, &here, &base, &["parent"])
        .failed
        .is_empty());

    // 依次是：已挂在别的空间、正常、落在已挂载工程的范围内、目录不存在、正常
    let r = mount_many(
        &state,
        &here,
        &base,
        &["taken", "fresh", "parent/child", "ghost", "fresh2"],
    );
    assert_eq!(names_of(&r.added), vec!["fresh", "fresh2"]);
    // 已挂在别的空间的不进 failed：它有后续动作（移过来），单独一栏
    assert_eq!(r.elsewhere.len(), 1);
    assert_eq!(r.elsewhere[0].name, "taken");
    assert_eq!(r.elsewhere[0].space_name, "别处");
    assert!(r.pending.is_empty());
    // 路径无效的在规范化那一遍就筛掉了，所以排在前面
    assert_eq!(r.failed.len(), 2, "{:?}", r.failed);
    assert!(
        r.failed[0].starts_with("ghost: Path not found"),
        "{}",
        r.failed[0]
    );
    assert!(
        r.failed[1].starts_with(
            "child: This folder is already covered by project “parent” in space “这里”"
        ),
        "{}",
        r.failed[1]
    );

    let on_disk = Config::load(&cfg_path);
    assert_eq!(
        names_of(&on_disk.projects),
        vec!["taken", "parent", "fresh", "fresh2"]
    );

    fs::remove_dir_all(&base).unwrap();
}

/// 同一批里既选了父目录又选了它的子目录：只挂父目录，子目录那份略过。
/// 不算失败、也不需要确认（没有任何已存在的工程会消失），而且与选中的先后顺序无关。
#[test]
fn batch_mount_keeps_only_the_parent_when_both_are_picked() {
    for order in [["repo/guide", "repo"], ["repo", "repo/guide"]] {
        let base = dirs_with_docs("inbatch", &["repo/guide"]);
        let state = AppState::new(base.join("cfg/config.json"));
        let sid = state.update(|cfg| space::add(cfg, "S")).unwrap().id;

        let r = mount_many(&state, &sid, &base, &order);
        assert!(r.failed.is_empty(), "{:?}", r.failed);
        assert!(r.pending.is_empty());
        assert_eq!(names_of(&r.added), vec!["repo"]);
        assert_eq!(names_of(&state.config().projects), vec!["repo"]);

        fs::remove_dir_all(&base).unwrap();
    }
}

/// 先挂子级、再挂父级：父目录会并入已挂载的子工程。并入会让那些工程从各自的空间里消失，
/// 所以没确认之前什么都不能动，只报告会并入谁（含别的空间的）；确认之后才真的挂。
#[test]
fn parent_mount_waits_for_confirmation_before_absorbing() {
    let base = dirs_with_docs("confirm", &["mono/api", "mono/web", "solo"]);
    let cfg_path = base.join("cfg/config.json");
    let state = AppState::new(cfg_path.clone());
    let work = state.update(|cfg| space::add(cfg, "工作")).unwrap().id;
    let tools = state.update(|cfg| space::add(cfg, "我的工具")).unwrap().id;
    mount_many(&state, &work, &base, &["mono/api"]);
    mount_many(&state, &tools, &base, &["mono/web"]);

    // 第一次：mono 会并入两个工程 → 挂起；同一批里的 solo 不受牵连，照常挂上
    let r = mount_many(&state, &tools, &base, &["mono", "solo"]);
    assert_eq!(names_of(&r.added), vec!["solo"]);
    assert!(r.failed.is_empty(), "{:?}", r.failed);
    assert_eq!(r.pending.len(), 1);
    let p = &r.pending[0];
    assert_eq!(p.name, "mono");
    let absorbs: Vec<_> = p
        .absorbs
        .iter()
        .map(|a| (a.name.as_str(), a.space_name.as_str()))
        .collect();
    assert_eq!(absorbs, vec![("api", "工作"), ("web", "我的工具")]);
    // 配置原样：两个子工程都还在，mono 没挂
    assert_eq!(
        names_of(&Config::load(&cfg_path).projects),
        vec!["api", "web", "solo"]
    );

    // 确认：把挂起项报回来的路径原样传回
    let confirmed = state
        .update(|cfg| {
            Ok(project::add_many(
                cfg,
                &tools,
                std::slice::from_ref(&p.path),
                true,
            ))
        })
        .unwrap();
    assert!(confirmed.pending.is_empty());
    assert_eq!(names_of(&confirmed.added), vec!["mono"]);
    let on_disk = Config::load(&cfg_path);
    assert_eq!(names_of(&on_disk.projects), vec!["solo", "mono"]);
    assert!(
        on_disk.projects.iter().all(|p| p.space_id == tools),
        "「工作」空间里的 api 已并入"
    );

    fs::remove_dir_all(&base).unwrap();
}

/// 先挂 `X/docs`（推断名是「X」）、再挂 `X`：父工程应当就叫「X」。
/// 并入之后「X」这个名字已经空出来了，多一个序号只会让人以为有两份。
#[test]
fn parent_takes_over_the_name_of_the_child_it_absorbs() {
    let base = dirs_with_docs("rename", &["Acme/docs"]);
    let state = AppState::new(base.join("cfg/config.json"));
    let sid = state.update(|cfg| space::add(cfg, "S")).unwrap().id;

    let child = mount_many(&state, &sid, &base, &["Acme/docs"]);
    assert_eq!(names_of(&child.added), vec!["Acme"]);
    let parent = mount_with(&state, &sid, &base, &["Acme"], true);
    assert_eq!(names_of(&parent.added), vec!["Acme"]);
    assert_eq!(names_of(&state.config().projects), vec!["Acme"]);

    // 名字确实被别的工程占着时照旧加序号
    let other = dirs_with_docs("rename2", &["Acme"]);
    let dup = mount_many(&state, &sid, &other, &["Acme"]);
    assert_eq!(names_of(&dup.added), vec!["Acme 2"]);

    fs::remove_dir_all(&base).unwrap();
    fs::remove_dir_all(&other).unwrap();
}

/// 「重新定位」只换目录、不合并工程：新位置包住了别的工程就拒绝。
/// 放行会在配置里留下嵌套挂载，下次启动被迁移逻辑悄悄并掉。
#[test]
fn relocating_onto_a_dir_that_contains_other_projects_is_rejected() {
    let base = dirs_with_docs("relocate", &["mono/api", "mono/web", "old"]);
    let state = AppState::new(base.join("cfg/config.json"));
    let sid = state.update(|cfg| space::add(cfg, "S")).unwrap().id;
    let r = mount_many(&state, &sid, &base, &["mono/api", "mono/web", "old"]);
    let old = r.added[2].id.clone();
    let api = r.added[0].id.clone();
    let mono = base.join("mono").to_string_lossy().to_string();

    let err = state
        .update(|cfg| project::set_path(cfg, &old, &mono))
        .unwrap_err();
    assert!(
        err.to_string().starts_with(
            "The new location contains mounted projects: “api” and others (2 in total)"
        ),
        "{err}"
    );
    assert_eq!(
        names_of(&state.config().projects),
        vec!["api", "web", "old"]
    );

    // 把工程自己挪到它的父目录不算：没有别的工程牵涉进来
    fs::create_dir_all(base.join("wide/inner")).unwrap();
    let inner = base.join("wide/inner").to_string_lossy().to_string();
    let wide = base.join("wide").to_string_lossy().to_string();
    state
        .update(|cfg| project::set_path(cfg, &api, &inner))
        .unwrap();
    state
        .update(|cfg| project::set_path(cfg, &api, &wide))
        .unwrap();

    fs::remove_dir_all(&base).unwrap();
}

/// 挂载路径全局唯一：目录已挂在别的空间时，往当前空间再挂会被拒，
/// 而当前空间的栏 1 里看不到它 —— 所以错误必须点名它在哪个空间、叫什么。
/// 路径换一种写法（尾部斜杠、大小写不敏感文件系统上的另一种大小写）也是同一个目录。
#[test]
fn remount_from_another_space_is_rejected_whatever_the_spelling() {
    let base = dirs_with_docs("remount", &["Work/code/Readout"]);
    let mut cfg = Config::default();
    let other = space::add(&mut cfg, "其他").unwrap().id;
    let tools = space::add(&mut cfg, "我的工具").unwrap().id;
    let real = base.join("Work/code/Readout");
    let mounted = project::add(&mut cfg, &other, real.to_str().unwrap(), None).unwrap();

    let expect = "This folder is already mounted as “Readout” in space “其他”";
    let mut spellings = vec![
        real.to_string_lossy().to_string(),
        format!("{}/", real.display()),
    ];
    // 大小写不敏感的文件系统（macOS 默认）上，小写拼写指向同一个目录；
    // canonicalize 会还原成磁盘上的真实大小写，所以照样认得出来
    let lower = base.join("work/code/Readout");
    if lower.exists() {
        assert_eq!(
            project::normalize_dir(lower.to_str().unwrap()).unwrap(),
            mounted.path
        );
        spellings.push(lower.to_string_lossy().to_string());
    }

    for path in &spellings {
        for space_id in [&tools, &other] {
            let err = project::add(&mut cfg, space_id, path, None).unwrap_err();
            assert_eq!(err.to_string(), expect, "{path}");
        }
    }

    // 走批量入口（界面上单选目录也走它）：别的空间挂过的不是 Err 也不算失败，
    // 而是带着工程 id 单独报告，界面据此给出「移到当前空间」
    let r = project::add_many(&mut cfg, &tools, &spellings[..1], false);
    assert!(r.added.is_empty() && r.failed.is_empty() && r.pending.is_empty());
    assert_eq!(r.elsewhere.len(), 1);
    assert_eq!(r.elsewhere[0].project_id, mounted.id);
    assert_eq!(r.elsewhere[0].space_name, "其他");
    // 已经在当前空间的没有可移的，照旧是一条原因
    let same = project::add_many(&mut cfg, &other, &spellings[..1], false);
    assert!(same.elsewhere.is_empty());
    assert_eq!(same.failed, vec![format!("Readout: {expect}")]);
    assert_eq!(cfg.projects.len(), 1, "被拒的目录不该留下任何痕迹");

    // 照着提示把它移到当前空间之后，就在当前空间了
    project::move_to_space(&mut cfg, &mounted.id, &tools).unwrap();
    assert_eq!(cfg.projects[0].space_id, tools);

    fs::remove_dir_all(&base).unwrap();
}
