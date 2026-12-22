// release 构建在 Windows 上按 GUI 子系统链接，否则启动时会多弹一个控制台窗口。不能删
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    readout_lib::run()
}
