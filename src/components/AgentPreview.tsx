/**
 * 「复制给 agent」的预览。标注面板底部的眼睛按钮打开，框里就是将要进剪贴板的原文，一字不差。
 *
 * 为什么要有：复制出去的东西带着指令（「请按我的批注修改……」），用户在粘贴前看不到，
 * 就只能凭信任把它发给一个会动手改文件的 agent。预览里能直接换指令档位、即时看到结果，
 * 看准了再复制；档位与面板底部的分体按钮是同一个，在这里换了，那边也跟着换。
 *
 * 显示的是纯文本而不是渲染后的 Markdown：要确认的正是「粘过去是什么」，渲染反而藏掉了细节。
 * 条目位置在打开的那一刻算好（`marksItems`），之后正文被外部改了也不跟着跳 ——
 * 预览与复制的必须是同一份。
 */
import { tr } from "../i18n";
import { useEffect, useState } from "react";
import { ClipboardCopy } from "lucide-react";
import { ICON_MD } from "../ui/iconSize";

import { api, errText } from "../api";
import {
  batchDone,
  copyPrompt,
  formatBatch,
  INTENT_DESC,
  INTENT_LABELS,
  type Intent,
  type PromptItem,
} from "../lib/agentPrompt";
import { Modal } from "../ui/Modal";

import "./AgentPreview.css";

const INTENTS: Intent[] = ["edit", "ask", "context"];

interface Props {
  projectId: string;
  rel: string;
  items: PromptItem[];
  intent: Intent;
  onIntent: (it: Intent) => void;
  onClose: () => void;
}

export function AgentPreview({ projectId, rel, items, intent, onIntent, onClose }: Props) {
  const [path, setPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .docRefPath(projectId, rel)
      .then((p) => alive && setPath(p))
      .catch((e) => alive && setError(errText(e)));
    return () => {
      alive = false;
    };
  }, [projectId, rel]);

  const text = path === null ? null : formatBatch(path, items, intent);

  async function copy() {
    if (text !== null && (await copyPrompt(text, batchDone(items.length)))) onClose();
  }

  const footer = (
    <>
      <span className="mp-seg ap-seg">
        {INTENTS.map((it) => (
          <button
            key={it}
            className={`mp-f${it === intent ? " on" : ""}`}
            title={INTENT_DESC[it]}
            onClick={() => onIntent(it)}
          >
            {INTENT_LABELS[it]}
          </button>
        ))}
      </span>
      <span className="ap-meta">
        {tr("{0} {0|item|items}{1}", items.length, text !== null && tr(" · {0} characters", text.length))}
      </span>
      <button className="btn btn-primary" disabled={text === null} onClick={() => void copy()}>
        <ClipboardCopy size={ICON_MD} />
        {tr("Copy")}
      </button>
    </>
  );

  return (
    <Modal open title={tr("Copy for agent · Preview")} footer={footer} onClose={onClose}>
      {error ? (
        <div className="ap-error">{error}</div>
      ) : text === null ? (
        <div className="ap-loading">{tr("Reading…")}</div>
      ) : (
        <pre className="ap-text">{text}</pre>
      )}
    </Modal>
  );
}
