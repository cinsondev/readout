/**
 * 空间管理弹框 —— 应用里唯一的「另一个界面」，装在通用 Modal 里。
 *
 * 两态：空间列表 → 某个空间的详情。做成两态而不是左右两栏，
 * 是因为两级信息的密度差得远 —— 空间通常只有几个、要一眼看全，
 * 工程则要内联改名、换色、重新定位，挤在一条窄侧栏里施展不开。
 *
 * 跨越 header / body 的状态（忙碌、错误、删除确认）都提在这一层：
 * Modal 的标题栏由本组件组装，子组件只负责各自的内容区。
 *
 * 删除空间放在标题栏而不是详情内容里：它作用于整个空间，与标题（空间名）同级；
 * 确认的说明文案太长，标题栏放不下，借用底部条显示。
 *
 * 新建空间只在空间 / 工程切换框的左栏底部：切换与新建本是一件事，这里只做整理（改名、删除、排序、看工程）。
 */
import { tr } from "../i18n";
import { useEffect, useState } from "react";
import { ArrowLeft, Trash2 } from "lucide-react";
import { ICON_LG } from "../ui/iconSize";

import { errText } from "../api";
import { projectsOf, spacesOf, useStore } from "../store";
import { Modal } from "../ui/Modal";
import { ClusterPicker } from "./ClusterPicker";
import { MountReview } from "./MountReview";
import { SpaceDetail } from "./SpaceDetail";
import { SpaceList } from "./SpaceList";

import "./SpaceManager.css";

export function SpaceManager() {
  const isOpen = useStore((s) => s.spacesOpen);
  const closeSpaces = useStore((s) => s.closeSpaces);
  const space = useStore((s) => s.config?.spaces.find((x) => x.id === s.spacesDetailId) ?? null);
  const openSpaces = useStore((s) => s.openSpaces);
  const spaceCount = useStore((s) => spacesOf(s.config).length);
  const projectCount = useStore((s) => projectsOf(s.config, s.spacesDetailId).length);
  const pickAndAdd = useStore((s) => s.pickAndAdd);
  const pickAndDiscover = useStore((s) => s.pickAndDiscover);
  const removeSpace = useStore((s) => s.removeSpace);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 记「正在确认删除哪个空间」而不是一个布尔：确认态由 id 比对得出，
  // 详情切到另一个空间时它当场就不成立，不会把对 A 的确认带到 B 上
  const [confirmDelId, setConfirmDelId] = useState<string | null>(null);
  const spaceId = space?.id ?? null;
  const confirmDel = spaceId !== null && confirmDelId === spaceId;

  // 返回列表或弹框关掉都要忘掉确认态，否则再进同一个空间会直接停在「确认删除」上。
  // 用 effect 而不是只在 close() 里清：store 里打开文档时会直接关弹框，不经过 close()
  useEffect(() => {
    if (!isOpen || spaceId === null) setConfirmDelId(null);
  }, [isOpen, spaceId]);

  /** 主路径：选一个目录，整个挂上。子目录里的文档由树视图分层，什么都不会漏；
   *  它若包住了已挂载的子工程，那些会被吸收进来。 */
  async function addWhole() {
    if (!space) return;
    await run(() => pickAndAdd(space.id));
  }

  /** 备选路径：把一个 monorepo 拆成几个并列工程。选目录 → 扫出文档簇 → 勾选着挂。 */
  async function addSplit() {
    if (!space) return;
    await run(() => pickAndDiscover(space.id));
  }

  async function run(job: () => Promise<unknown>) {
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

  async function confirmRemove() {
    if (!space) return;
    try {
      // 成功后 store 会把详情退回列表，确认态随之由上面的 effect 清掉
      await removeSpace(space.id);
    } catch (e) {
      setError(errText(e));
      setConfirmDelId(null);
    }
  }

  function close() {
    setError(null);
    setConfirmDelId(null);
    closeSpaces();
  }

  const title = space ? (
    <>
      <button className="btn modal-back" onClick={() => openSpaces(null)} title={tr("Back to all spaces")}>
        <ArrowLeft size={ICON_LG} />
      </button>
      {space.name}
    </>
  ) : (
    <>
      {tr("Spaces")}
      {spaceCount > 0 && <span className="sp-count">{spaceCount}</span>}
    </>
  );

  const actions = !space ? null : confirmDel ? (
    <>
      <button
        className="btn btn-danger sp-del-confirm"
        onClick={(e) => {
          // 「确认删除」出现的位置与「删除空间」有重叠，双击后者的第二下会落在这里。
          // 连击的第二下不算确认（键盘触发时 detail 为 0，不受影响）
          if (e.detail > 1) return;
          void confirmRemove();
        }}
      >
        {tr("Delete")}
      </button>
      <button className="btn" onClick={() => setConfirmDelId(null)}>
        {tr("Cancel")}
      </button>
    </>
  ) : (
    <button
      className="btn"
      // 后端同样拒绝：零空间时栏 1 无处可挂工程
      disabled={spaceCount <= 1}
      title={spaceCount <= 1 ? tr("At least one space is required") : undefined}
      onClick={() => {
        // 底部条里错误优先于确认说明，先清掉上一次操作留下的旧错误，
        // 否则用户看不到「会一并取消挂载几个工程」就去点确认了
        setError(null);
        setConfirmDelId(space.id);
      }}
    >
      <Trash2 size={ICON_LG} />
      {tr("Delete space")}
    </button>
  );

  // 底部条固定占位：错误显示在这里而不是挤进内容区，弹框高度是定死的，
  // 内容区再被一条红字推着走会让列表跳动。删除确认的说明也放这里，理由相同
  const footer = error ? (
    <span className="modal-foot-error">{error}</span>
  ) : space && confirmDel ? (
    <span className="modal-foot-ask">
      {tr("Delete “{0}”? {1}", space.name, projectCount > 0 &&
        tr("Its {0} {0|project|projects} will be unmounted too. Files on disk are not affected", projectCount))}
    </span>
  ) : space ? (
    <span>
      {tr("{0} {0|project|projects}{1}", projectCount, projectCount > 1 && tr(" · Drag in the sidebar to reorder"))}
    </span>
  ) : (
    <span>
      {tr("{0} {0|space|spaces}{1}", spaceCount, spaceCount > 1 && tr(" · Drag to reorder"))}
    </span>
  );

  return (
    <>
      <Modal open={isOpen} title={title} actions={actions} footer={footer} onClose={close}>
        {space ? (
          <SpaceDetail
            key={space.id}
            space={space}
            busy={busy}
            onError={setError}
            onAddProject={addWhole}
            onAddSplit={addSplit}
          />
        ) : (
          <SpaceList onError={setError} />
        )}
      </Modal>
      {/* 勾选器叠在空间管理之上，关掉它回到原来的空间详情 */}
      <ClusterPicker />
      {/* 挂载确认框同理；它也会从栏 1 的「添加工程」直接弹出，那时底下没有空间管理 */}
      <MountReview />
    </>
  );
}
