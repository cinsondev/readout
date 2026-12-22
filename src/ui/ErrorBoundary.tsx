/**
 * 渲染出错时的兜底。React 里任何一个组件抛错，没有边界就整棵树卸载、窗口一片白 ——
 * 而正文渲染的是用户的任意 Markdown，恰恰最容易撞上没料到的内容。
 *
 * 两层：正文一层（`content`），坏掉一篇不影响切到别的标签；应用根一层（`app`），兜住其余。
 * 错误原文可以复制，方便贴进 issue。
 */
import { Component, type ReactNode } from "react";

import { api, errText } from "../api";
import { tr } from "../i18n";

interface Props {
  scope: "app" | "content";
  /** 变了就重新尝试渲染：正文按当前标签给，换一篇即恢复 */
  resetKey?: string | null;
  children: ReactNode;
}

export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(e: unknown) {
    return { error: e instanceof Error ? e : new Error(errText(e)) };
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const inContent = this.props.scope === "content";
    return (
      <div className="empty-hint" role="alert">
        <div>{inContent ? tr("Something went wrong while displaying this document") : tr("Something went wrong")}</div>
        <code>{error.message}</code>
        <div>
          <button
            className="btn"
            onClick={() => (inContent ? this.setState({ error: null }) : window.location.reload())}
          >
            {inContent ? tr("Try again") : tr("Reload window")}
          </button>{" "}
          <button
            className="btn"
            onClick={() => void api.clipboardWrite(error.stack ?? error.message).catch(() => {})}
          >
            {tr("Copy error details")}
          </button>
        </div>
      </div>
    );
  }
}
