/**
 * 正文里的图片。四种来源，一个原则：**显示不出来时说清楚为什么**，而不是留一个灰底裂图让人猜。
 *
 *   * 网络图片 / `data:image`：原样交给 webview，加载失败换成占位。
 *   * 工程内的相对路径（最常见）：直接拼资源协议 URL；加载失败再问 Rust 一次 ——
 *     `/x` 按约定相对挂载根，找不到时它可能是 macOS / Linux 的绝对路径，Rust 会再试。
 *   * 越出挂载点的相对路径、本机绝对路径（`C:\x`、`file:///…`）：资源协议的 URL 里要带工程 id，
 *     落在哪个工程只有 Rust 知道，先问再渲染。
 *   * 都不行：占位里写明是「文件不存在」还是「不在任何已挂载的工程内」，悬停给出原始路径。
 *
 * 绝对路径只在 Rust 里换算成 `(工程, 相对路径)`，读文件仍走资源协议的边界校验 ——
 * 挂载目录以外的文件照样读不到，只是能告诉用户「去挂上它」。
 */
import { tr } from "../i18n";
import { useEffect, useState } from "react";

import { api } from "../api";
import { assetUrl, safeDecode } from "../lib/path";
import type { AssetResolved } from "../types";

/** README 里 `<img width="120" align="right">` 这类排版意图，原样带到 <img> 上。 */
type Size = Record<string, unknown>;

interface Common {
  alt: string;
  title?: string;
  size?: Size;
}

/** 网络图片、data: 图片。 */
export function ExternalImage({ src, alt, title, size }: Common & { src: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (failed) return <BrokenImage alt={alt} target={src} reason={tr("Could not load the remote image")} />;
  return (
    <img src={src} alt={alt} title={title} loading="lazy" onError={() => setFailed(true)} {...size} />
  );
}

/** 工程内按约定路径能找到的图片。加载失败才去问 Rust，常见路径上不多一次 IPC。 */
export function LocalImage({
  projectId,
  rel,
  fromRel,
  target,
  alt,
  title,
  size,
}: Common & { projectId: string; rel: string; fromRel: string; target: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [projectId, rel]);
  if (failed) {
    return (
      <ResolvedImage projectId={projectId} fromRel={fromRel} target={target} alt={alt} title={title} size={size} />
    );
  }
  return (
    <img
      src={assetUrl(projectId, rel)}
      alt={alt}
      title={title}
      loading="lazy"
      onError={() => setFailed(true)}
      {...size}
    />
  );
}

/** 落在哪要先问 Rust 的图片：越出挂载点、本机绝对路径、按约定路径加载失败的。 */
export function ResolvedImage({
  projectId,
  fromRel,
  target,
  alt,
  title,
  size,
}: Common & { projectId: string; fromRel: string; target: string }) {
  const [hit, setHit] = useState<AssetResolved | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setHit(null);
    setFailed(false);
    api
      .assetResolve(projectId, fromRel, target)
      .then((r) => alive && setHit(r))
      .catch(() => alive && setHit({ status: "missing" }));
    return () => {
      alive = false;
    };
  }, [projectId, fromRel, target]);

  // 打印窗口靠这个类名判断「还有图在解析」，改名要同步 print/PrintView.tsx
  if (!hit) return <span className="md-img-pending" />;
  if (hit.status === "unmounted") {
    return <BrokenImage alt={alt} target={target} reason={tr("The image is not inside any mounted project")} />;
  }
  if (hit.status === "missing" || failed) {
    return <BrokenImage alt={alt} target={target} reason={failed ? tr("Could not decode the image") : tr("Image file not found")} />;
  }
  return (
    <img
      src={assetUrl(hit.projectId, hit.rel)}
      alt={alt}
      title={title}
      loading="lazy"
      onError={() => setFailed(true)}
      {...size}
    />
  );
}

/** 显示不出来的图片：替代文字（没有就用文件名）+ 原因，悬停看原始路径。 */
function BrokenImage({ alt, target, reason }: { alt: string; target: string; reason: string }) {
  const name = alt || safeName(target);
  return (
    <span className="md-img-missing" title={`${reason}\n${safeDecode(target)}`}>
      {reason}
      {name && <span className="md-img-name">: {name}</span>}
    </span>
  );
}

/** 路径的最后一段，给没写替代文字的图片当名字。data: 地址太长，不拿来当名字。 */
function safeName(target: string): string {
  if (/^data:/i.test(target)) return "";
  const path = safeDecode(target).split(/[?#]/)[0];
  return path.split(/[\\/]/).filter(Boolean).pop() ?? "";
}
