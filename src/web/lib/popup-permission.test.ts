import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { popupPermission } from "@/web/lib/popup-permission.ts";

function browser({ permission, touchOnly }: { permission?: string; touchOnly: boolean }) {
  if (permission) vi.stubGlobal("Notification", { permission });
  vi.stubGlobal("window", {
    matchMedia: (query: string) => ({
      matches: touchOnly && query === "(pointer: coarse) and (hover: none)",
    }),
  });
}

describe("popupPermission", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is the browser's answer on a desktop", () => {
    browser({ permission: "default", touchOnly: false });
    expect(popupPermission()).toBe("default");
  });

  it("is unsupported on a phone or tablet, even where the browser has pop-ups", () => {
    browser({ permission: "granted", touchOnly: true });
    expect(popupPermission()).toBe("unsupported");
  });

  it("is unsupported where the browser has no pop-ups", () => {
    browser({ touchOnly: false });
    expect(popupPermission()).toBe("unsupported");
  });
});
