/**
 * 空间的标识块：名字首字 + 按 id 哈希出的底色。
 *
 * 空间在数据模型里只有名字，两个空间的工程列表长得一模一样时，用户只能靠读字分辨自己在哪。
 * 不给 Space 加 color 字段：颜色由 id 决定，同一个空间在任何机器、任何时候都是同一种颜色，
 * 也不用在空间管理页再多一个要人去设的东西。色相取自工程那套 8 色，整个应用只有一组彩色。
 * 底色是该色的浅底、文字用该色本身，而不是白字压纯色：黄色上的白字看不清。
 */
import { SPACE_COLORS, type Space } from "../types";

import "./SpaceMark.css";

function spaceColor(id: string) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return SPACE_COLORS[h % SPACE_COLORS.length];
}

export function SpaceMark({ space, size = 18 }: { space: Space | null; size?: number }) {
  // 没有空间：虚线空框，是「这里还没东西」而不是一个叫「没有空间」的空间
  if (!space) return <span className="space-mark empty" style={{ width: size, height: size }} />;
  // 首个「字符」而不是首个 UTF-16 单元，emoji 开头的名字才不会被劈成半个
  const first = Array.from(space.name.trim())[0] ?? "?";
  return (
    <span
      className="space-mark"
      data-color={spaceColor(space.id)}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.6) }}
      aria-hidden
    >
      {first}
    </span>
  );
}
