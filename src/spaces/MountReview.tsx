/**
 * 挂载确认框 —— 挂载时凡是要用户拿主意的，都在这里问，三个入口（空间管理、栏 1、拆分挂载）共用。
 *
 * 要拿主意的只有两种：
 * - 挂上会并入已挂载的工程（先挂了子目录、现在挂它的父目录）。并入会让那些工程从各自的空间里消失，
 *   名称、备注、颜色也不保留，而且可能牵涉别的空间 —— 这种事不能不问就做；
 * - 同一个目录已经挂在别的空间。挂载路径全局唯一，想在这里看到它只能把那个工程移过来。
 * 挂不上且无事可做的原因顺带列在最后：同一次操作的结果不该分散在两处。
 *
 * 每一行各带自己的按钮，而不是标题栏一个总的「确认」：两类动作混在一个框里，
 * 总按钮说不清它确认的是哪一类。全部处理完框自己关，中途关掉等于剩下的都不做。
 */
import { joinNames, tr } from "../i18n";
import { useState } from "react";
import { FolderPlus } from "lucide-react";
import { ICON_LG } from "../ui/iconSize";

import { errText } from "../api";
import { type MountReview as Review, useStore } from "../store";
import type { Absorbed } from "../types";
import { Modal } from "../ui/Modal";

export function MountReview() {
  const review = useStore((s) => s.mountReview);
  // 拆成内外两层：框关掉时内层卸载，忙碌与错误状态不会带到下一次打开
  return review ? <Dialog review={review} /> : null;
}

function Dialog({ review }: { review: Review }) {
  const spaceName = useStore(
    (s) => s.config?.spaces.find((x) => x.id === review.spaceId)?.name ?? "",
  );
  const confirmAbsorb = useStore((s) => s.confirmAbsorb);
  const dismissAbsorb = useStore((s) => s.dismissAbsorb);
  const moveHere = useStore((s) => s.moveHere);
  const close = useStore((s) => s.closeMountReview);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(job: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await job();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  const title = (
    <>
      <FolderPlus size={ICON_LG} />
      {tr("Confirm mounting")}
    </>
  );

  const footer = error ? (
    <span className="modal-foot-error">{error}</span>
  ) : (
    <span>
      {tr("Mounting in “{0}”{1}", spaceName, review.added > 0 && tr(" · {0} mounted", review.added))}
      {/* 只剩「没挂上」的说明时没有什么可放弃的，这句就不该出现 */}
      {review.pending.length + review.elsewhere.length > 0 && tr(" · Closing this dialog skips the rest")}
    </span>
  );

  return (
    <Modal open elevated title={title} footer={footer} onClose={close}>
      {review.pending.length > 0 && (
        <>
          <div className="pick-group-label">{tr("Needs confirmation: mounting these folders absorbs projects that are already mounted")}</div>
          {/* 写成一个字符串：JSX 里直接折行会在中文之间多出一个空格 */}
          <div className="mr-note">
            {tr("Absorbed projects no longer appear on their own. Their documents move into the new project’s folder tree, and open tabs follow. ") +
              tr("Their names, notes and colors are not kept. Files on disk are not affected.")}
          </div>
          {review.pending.map((p) => (
            <div className="mr-row" key={p.path}>
              <div className="mr-text">
                <div className="mr-name">{p.name}</div>
                <div className="mr-path" title={p.path}>
                  {p.path}
                </div>
                <div className="mr-detail">
                  {tr("Absorbs {0} {0|project|projects}:", p.absorbs.length)}
                  {groupBySpace(p.absorbs).map((g) => (
                    <div key={g.spaceId}>
                      {g.spaceId === review.spaceId ? (
                        tr("In the current space “{0}”: ", g.spaceName)
                      ) : (
                        <>
                          <span className="pick-tag warn">{tr("will disappear from that space")}</span>{tr(" In “{0}”: ", g.spaceName)}
                        </>
                      )}
                      {joinNames(g.names)}
                    </div>
                  ))}
                </div>
              </div>
              <div className="mr-actions">
                <button
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => void run(() => confirmAbsorb(p.path))}
                >
                  {tr("Confirm")}
                </button>
                <button className="btn" disabled={busy} onClick={() => dismissAbsorb(p.path)}>
                  {tr("Cancel")}
                </button>
              </div>
            </div>
          ))}
        </>
      )}

      {review.elsewhere.length > 0 && (
        <>
          <div className="pick-group-label">
            {tr("Already mounted in another space. A folder can only be mounted once, but you can move it here")}
          </div>
          {review.elsewhere.map((e) => (
            <div className="mr-row" key={e.projectId}>
              <div className="mr-text">
                <div className="mr-name">{e.name}</div>
                <div className="mr-path" title={e.path}>
                  {e.path}
                </div>
                <div className="mr-detail">{tr("Currently in “{0}”", e.spaceName)}</div>
              </div>
              <div className="mr-actions">
                <button
                  className="btn btn-primary"
                  disabled={busy}
                  title={tr("Move “{0}” from “{1}” to “{2}”", e.name, e.spaceName, spaceName)}
                  onClick={() => void run(() => moveHere(e.projectId))}
                >
                  {tr("Move to current space")}
                </button>
              </div>
            </div>
          ))}
        </>
      )}

      {review.failed.length > 0 && (
        <>
          <div className="pick-group-label">{tr("Not mounted")}</div>
          {review.failed.map((f) => (
            <div className="mr-failed" key={f}>
              {f}
            </div>
          ))}
        </>
      )}
    </Modal>
  );
}

/** 按空间归组：用户要看的是「哪个空间会少掉哪些工程」，而不是一长串平铺的名字。 */
function groupBySpace(absorbs: Absorbed[]) {
  const groups: { spaceId: string; spaceName: string; names: string[] }[] = [];
  for (const a of absorbs) {
    const g = groups.find((x) => x.spaceId === a.spaceId);
    if (g) g.names.push(a.name);
    else groups.push({ spaceId: a.spaceId, spaceName: a.spaceName, names: [a.name] });
  }
  return groups;
}
