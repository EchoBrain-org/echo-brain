import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("publishes one entry point", () => {
  const { exports } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { exports: Record<string, unknown> };
  expect(Object.keys(exports)).toEqual(["."]);
});
