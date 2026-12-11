import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
const canonicalDigest = "f93f424c6637b8648c12aae1624f8f439b79c4b232429f594629f7e396d7868e";
assert.equal(createHash("sha256").update(readFileSync(new URL("../src/lib/supplier-onboarding-contracts.ts", import.meta.url))).digest("hex"),canonicalDigest,"Refresh the canonical supplier onboarding contract and its pinned digest together");
console.log("Canonical supplier onboarding contract copy verified");
