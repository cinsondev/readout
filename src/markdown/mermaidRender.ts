/**
 * mermaid 渲染与「复制为图片」。正文里的图、全屏查看器、导出共用这一处。
 *
 * mermaid 的配置是全局的：initialize 之后才 render，两者之间若插进另一次 initialize
 * （正文用暗色、导出用亮色）就会串台。所以所有渲染排成一条队，各自 initialize 再 render。
 */
import { tr } from "../i18n";
import { api } from "../api";

let seq = 0;
let queue: Promise<unknown> = Promise.resolve();

/** 导出图片用具体字体名：图片脱离了页面，CSS 变量在里面解析不到，会退成衬线体。 */
const EXPORT_FONT =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", "Microsoft YaHei", sans-serif';

/** 位图总像素上限。WebKit 的 canvas 超过一定面积会静默画成空白，宁可降一点倍率。 */
const MAX_PIXELS = 16_000_000;

interface RenderOpts {
  dark: boolean;
  /** 导出：标签改用 SVG 文本而不是 foreignObject（后者画进 canvas 会污染画布，读不出像素） */
  forExport?: boolean;
}

export function renderMermaid(code: string, { dark, forExport }: RenderOpts): Promise<string> {
  const job = queue.then(async () => {
    const mermaid = (await import("mermaid")).default;
    mermaid.initialize({
      startOnLoad: false,
      theme: dark ? "dark" : "default",
      securityLevel: "strict",
      fontFamily: forExport ? EXPORT_FONT : "var(--font-ui)",
      htmlLabels: !forExport,
      flowchart: { htmlLabels: !forExport },
    });
    const { svg } = await mermaid.render(`dsm-${++seq}`, code);
    return svg;
  });
  // 一次失败不能卡住后面的渲染
  queue = job.catch(() => {});
  return job;
}

/** SVG 的自然尺寸，取自 viewBox；mermaid 输出的 width 是 100%，不可用。 */
export function svgSize(svg: SVGSVGElement): { w: number; h: number } {
  const vb = svg.viewBox.baseVal;
  if (vb && vb.width > 0 && vb.height > 0) return { w: vb.width, h: vb.height };
  const r = svg.getBoundingClientRect();
  return { w: r.width || 1, h: r.height || 1 };
}

/**
 * 把图表以位图复制进系统剪贴板。
 *
 * 不论界面是明是暗，一律用亮色主题 + 白底：图是要贴到聊天、文档、幻灯片里去的，
 * 那些地方几乎都是白底，暗色图贴过去浅色字就看不见了。
 */
export async function copyMermaidImage(code: string): Promise<void> {
  const raw = await renderMermaid(code, { dark: false, forExport: true });
  const doc = new DOMParser().parseFromString(raw, "image/svg+xml");
  const el = doc.documentElement as unknown as SVGSVGElement;
  const vb = el.getAttribute("viewBox")?.split(/[\s,]+/).map(Number) ?? [];
  const w = vb[2] > 0 ? vb[2] : 800;
  const h = vb[3] > 0 ? vb[3] : 600;
  const scale = Math.min(2, Math.sqrt(MAX_PIXELS / (w * h)));
  const pw = Math.max(1, Math.round(w * scale));
  const ph = Math.max(1, Math.round(h * scale));
  // 显式宽高：mermaid 给的是 width="100%" + max-width，脱离页面后尺寸无从推断
  el.setAttribute("width", String(pw));
  el.setAttribute("height", String(ph));
  el.removeAttribute("style");
  const xml = new XMLSerializer().serializeToString(el);

  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
  await img.decode();

  const canvas = document.createElement("canvas");
  canvas.width = pw;
  canvas.height = ph;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error(tr("Could not create the image"));
  // eslint-disable-next-line no-restricted-syntax -- 复制出去的图片固定白底，与界面主题无关
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, pw, ph);
  ctx.drawImage(img, 0, 0, pw, ph);
  const { data } = ctx.getImageData(0, 0, pw, ph);
  await api.clipboardWriteImage(new Uint8Array(data.buffer), pw, ph);
}
