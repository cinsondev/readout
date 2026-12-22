/**
 * 「持续一阵子才算数」的布尔值：`flag` 连续为真超过 `delay` 毫秒才返回 true，变假立刻返回 false。
 *
 * 为的是窗口获焦时的强制重扫：绝大多数几十毫秒就完，若照实把「刷新中」画出来，
 * 每切回一次窗口底栏和栏 2 头部就闪一下。只有真慢的那几次才值得告诉用户在忙。
 * 变假不延迟：活干完了还挂着「在忙」比闪一下更误导。
 */
import { useEffect, useState } from "react";

export function useDelayedFlag(flag: boolean, delay = 400): boolean {
  const [late, setLate] = useState(false);

  useEffect(() => {
    if (!flag) {
      setLate(false);
      return;
    }
    const t = window.setTimeout(() => setLate(true), delay);
    return () => window.clearTimeout(t);
  }, [flag, delay]);

  // flag 已经变假时不等 effect 跑完再清，免得多渲染一帧「在忙」
  return flag && late;
}
