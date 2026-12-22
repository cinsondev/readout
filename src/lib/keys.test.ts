import { afterEach, describe, expect, it, vi } from "vitest";

/** 平台在模块加载时就判断好了，换平台要重新加载模块。 */
async function on(userAgent: string) {
  vi.resetModules();
  vi.stubGlobal("navigator", { userAgent });
  return import("./keys");
}
afterEach(() => vi.unstubAllGlobals());

describe("kbd", () => {
  it("keeps the symbols on macOS", async () => {
    const { kbd, FILE_MANAGER } = await on("Macintosh");
    expect(kbd("Search (⌘K)")).toBe("Search (⌘K)");
    expect(FILE_MANAGER).toBe("Finder");
  });

  it.each([
    ["Search (⌘K)", "Search (Ctrl+K)"],
    ["⌥⌘B", "Ctrl+Alt+B"],
    ["⇧⌘M", "Ctrl+Shift+M"],
    ["⌃Tab", "Ctrl+Tab"],
    ["⌘↵", "Ctrl+Enter"],
    ["⌘-", "Ctrl+-"],
    ["⌃⌘F", "Ctrl+F"],
  ])("writes %s as %s on Windows", async (mac, win) => {
    const { kbd, FILE_MANAGER } = await on("Windows NT 10.0");
    expect(kbd(mac)).toBe(win);
    expect(FILE_MANAGER).toBe("File Explorer");
  });
});
