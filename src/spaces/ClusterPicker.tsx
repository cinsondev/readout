/**
 * 文档簇勾选器 —— 「一次挂一堆」的入口。
 *
 * 存在的理由：AI 辅助开发下，文档是一次会话就能长出十几篇的，还经常长在
 * 你没预料的路径。实测一个 monorepo 手动挂了 8 个子目录，仍漏掉最大的一块
 * （104 篇，占该工程的 30%）。手动一个个选目录这条路，在这个节奏下必然漏。
 *
 * 这是「拆分挂载」的备选路径。主路径是直接挂父目录 —— 树视图会分层，什么都不会漏；
 * 只有想把 monorepo 拆成几个并列工程时才需要这里。
 */
import { tr } from "../i18n";
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, FolderOpen, Layers } from "lucide-react";
import { ICON_LG, ICON_MD, ICON_SM } from "../ui/iconSize";

import { errText } from "../api";
import { relTime } from "../lib/format";
import { mountFailureText, useStore } from "../store";
import { Modal } from "../ui/Modal";

export function ClusterPicker() {
  const picker = useStore((s) => s.picker);
  const closePicker = useStore((s) => s.closePicker);
  const addProjects = useStore((s) => s.addProjects);
  const spaceName = useStore(
    (s) => s.config?.spaces.find((x) => x.id === s.picker?.spaceId)?.name ?? "",
  );

  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const clusters = useMemo(() => picker?.clusters ?? [], [picker]);
  // 「整个目录」（rel 为空）单独拎出来：它和其余候选是互斥的选择，
  // 混在列表里用户会连同子目录一起勾上，挂出一堆重叠工程
  const whole = useMemo(() => clusters.find((c) => c.rel === "") ?? null, [clusters]);
  const parts = useMemo(() => clusters.filter((c) => c.rel !== ""), [clusters]);
  const available = useMemo(() => clusters.filter((c) => !c.mounted && !c.covered), [clusters]);

  // 每次打开重算默认勾选：未挂载的子簇全勾上，「整个目录」不勾 ——
  // 用户点开这个界面就是想拆着挂，整挂是备选
  useEffect(() => {
    if (!picker) return;
    setChecked(new Set(parts.filter((c) => !c.mounted && !c.covered).map((c) => c.path)));
    setError(null);
  }, [picker, parts]);

  if (!picker) return null;

  function toggle(path: string) {
    const next = new Set(checked);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setChecked(next);
  }

  async function confirm() {
    if (checked.size === 0) {
      closePicker();
      return;
    }
    setBusy(true);
    try {
      const failure = mountFailureText(await addProjects(picker!.spaceId, [...checked]));
      if (failure) {
        // 部分失败不关框：让用户看清哪几个没挂上、为什么
        setError(failure);
        setChecked(new Set());
      } else {
        closePicker();
      }
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  const title = (
    <>
      <Layers size={ICON_LG} />
      {tr("Choose folders to mount")}
    </>
  );

  const actions = (
    <>
      <button
        className="btn"
        onClick={() =>
          setChecked(new Set(parts.filter((c) => !c.mounted && !c.covered).map((c) => c.path)))
        }
      >
        {tr("Select all")}
      </button>
      <button className="btn" onClick={() => setChecked(new Set())}>
        {tr("Clear all")}
      </button>
      <button className="btn btn-primary" onClick={confirm} disabled={busy}>
        <Check size={ICON_MD} />
        {checked.size > 0 ? tr("Mount {0}", checked.size) : tr("Done")}
      </button>
    </>
  );

  const footer = error ? (
    <span className="modal-foot-error">{error}</span>
  ) : (
    <span>
      {tr("Mounting in “{0}” · {1} available{2}", spaceName, available.length, picker.truncated ? tr(" · Folder too large, only partly scanned") : tr(" · Scanned from {0}", picker.scanned))}
    </span>
  );

  return (
    <Modal open elevated title={title} actions={actions} footer={footer} onClose={closePicker}>
      {clusters.length === 0 ? (
        <div className="empty-hint">
          {/* 空状态插图，不是按钮图标，不取 iconSize 三档 */}
          <FolderOpen size={26} strokeWidth={1.5} />
          <div>{tr("No documents found in this folder")}</div>
        </div>
      ) : (
        <>
          {whole && (
            <>
              <div className="pick-group-label">{tr("The whole folder")}</div>
              <ClusterRow
                cluster={whole}
                checked={checked.has(whole.path)}
                onToggle={() => toggle(whole.path)}
              />
              {parts.length > 0 && (
                <div className="pick-group-label">
                  {tr("Or split it: each subfolder becomes its own project")}
                </div>
              )}
            </>
          )}
          {parts.map((c) => (
            <ClusterRow
              key={c.path}
              cluster={c}
              checked={checked.has(c.path)}
              onToggle={() => toggle(c.path)}
            />
          ))}
        </>
      )}
    </Modal>
  );
}

function ClusterRow({
  cluster,
  checked,
  onToggle,
}: {
  cluster: import("../types").Cluster;
  checked: boolean;
  onToggle: () => void;
}) {
  const { rel, name, count, lastMtime, mounted, covered, overlaps, path } = cluster;
  const taken = mounted || covered;

  return (
    <div className={`pick-row${taken ? " mounted" : ""}`}>
      <label className="pick-main">
        <input
          type="checkbox"
          className="pick-box"
          checked={checked}
          disabled={taken}
          onChange={onToggle}
        />
        <span className="pick-count">{count}</span>
        <span className="pick-text">
          <span className="pick-name">
            {rel || name}
            {mounted && <span className="pick-tag">{tr("Mounted")}</span>}
            {covered && <span className="pick-tag">{tr("Already covered by a mount")}</span>}
            {overlaps && (
              <span className="pick-tag warn">
                <AlertTriangle size={ICON_SM} />
                {tr("Absorbs projects already mounted inside it")}
              </span>
            )}
          </span>
          <span className="pick-meta" title={path}>
            {tr("{0} · changed {1}", rel ? tr("Will be named “{0}”", name) : name, relTime(lastMtime))}
          </span>
        </span>
      </label>
    </div>
  );
}
