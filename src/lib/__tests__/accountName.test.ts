import { describe, it, expect } from "vitest";
import { nextAccountName } from "@/lib/accountName";

describe("nextAccountName", () => {
  it("numbers the second and third account of one template", () => {
    expect(nextAccountName("Bulenox 50K", [])).toBe("Bulenox 50K");
    expect(nextAccountName("Bulenox 50K", ["Bulenox 50K"])).toBe("Bulenox 50K #2");
    expect(nextAccountName("Bulenox 50K", ["Bulenox 50K", "Bulenox 50K #2"])).toBe("Bulenox 50K #3");
    expect(nextAccountName("Bulenox 50K", ["Bulenox 50K", "Bulenox 50K #3"])).toBe("Bulenox 50K #2");
  });
});
