// What `--site` accepts. A site that can never match would silently record nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isUrlInScope, parseSiteHost } from "../../agents/skills/t3-recorder/lib/tab-filter.mjs";

const ACCEPTED = [
  ["shop.test", "shop.test"], ["HTTPS://Shop.TEST/login?next=/", "shop.test"], ["  shop.test ", "shop.test"], ["*.shop.test", "shop.test"],
  ["https://*.shop.test/", "shop.test"], [".shop.test", "shop.test"], ["localhost:3000", "localhost"], ["my_app.test:443", "my_app.test"],
  ["127.0.0.1:8080", "127.0.0.1"], ["[::1]:3000", "[::1]"], ["münchen.test", "xn--mnchen-3ya.test"],
];
const REFUSED = ["", " ", "*", ".", "*.", "shop.*", "a.*.test", "not a site", "ftp://shop.test", "t3code://app", "shop..test"];

for (const [site, host] of ACCEPTED) test(`accepts ${JSON.stringify(site)}`, () => assert.equal(parseSiteHost(site), host));
for (const site of REFUSED) test(`refuses ${JSON.stringify(site)}`, () => assert.throws(() => parseSiteHost(site), /Not a site/));

test("a site covers its subdomains, but not names that merely end the same", () => {
  const siteHosts = [parseSiteHost("*.shop.test")];
  assert.deepEqual(["https://shop.test/", "https://app.shop.test/", "https://myshop.test/"].map((url) => isUrlInScope(url, siteHosts)), [true, true, false]);
});
