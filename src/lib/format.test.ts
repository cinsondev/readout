import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLang } from "../i18n";
import { absTime, dirOf, listTime, relTime, relTimeShort, splitTail } from "./format";

// 用本地时间构造，断言不受运行机器的时区影响
const NOW = new Date(2026, 5, 17, 15, 0, 0);
const at = (...a: [number, number, number, number?, number?]) => new Date(...a).getTime() / 1000;
const ago = (s: number) => NOW.getTime() / 1000 - s;
const DAY = 86400;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  setLang("en");
});

describe("times", () => {
  it.each([
    [30, "just now", "now"],
    [60, "1 minute ago", "1m"],
    [7200, "2 hours ago", "2h"],
    [3 * DAY, "3 days ago", "3d"],
    [15 * DAY, "15 days ago", "2w"],
    [70 * DAY, "2 months ago", "2mo"],
    [800 * DAY, "2 years ago", "2y"],
  ])("%d seconds ago", (s, long, short) => {
    expect(relTime(ago(s))).toBe(long);
    expect(relTimeShort(ago(s))).toBe(short);
  });

  it("gets less precise with age in lists", () => {
    expect(listTime(at(2026, 5, 17, 9, 5))).toBe("09:05");
    expect(listTime(at(2026, 5, 16, 23, 59))).toBe("Yesterday");
    expect(listTime(at(2026, 5, 14))).toBe("Sun");
    expect(listTime(at(2026, 2, 3))).toBe("Mar 3");
    expect(listTime(at(2024, 2, 3))).toBe("Mar 2024");
    setLang("zh-CN");
    expect(listTime(at(2026, 2, 3))).toBe("3月3日");
  });

  it("shows nothing when the time is unknown", () => {
    expect([relTime(0), relTimeShort(0), listTime(0), absTime(0)]).toEqual(["", "", "", ""]);
  });

  it("pads the absolute time", () => {
    expect(absTime(at(2026, 0, 2, 3, 4))).toBe("2026-01-02 03:04");
  });
});

describe("splitTail", () => {
  it("leaves short titles alone", () => {
    expect(splitTail("Short title")).toEqual(["Short title", ""]);
  });

  it("keeps the part that tells similar titles apart", () => {
    expect(splitTail("Quarterly usage report (2026 Q1)")[1]).toBe("(2026 Q1)");
  });

  it("never splits an emoji", () => {
    const [head, tail] = splitTail(`${"a".repeat(10)}${"👩‍👩‍👧".repeat(8)}`);
    expect(tail).toBe("👩‍👩‍👧".repeat(8));
    expect(head).toBe("a".repeat(10));
  });
});

it("dirOf returns the folder, or nothing at the root", () => {
  expect([dirOf("a/b/c.md"), dirOf("c.md")]).toEqual(["a/b", ""]);
});
