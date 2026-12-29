import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanText, cleanTyped, draftFrom } from "./text.ts";

const people = { U1: { id: "hari-om", name: "Hari Om Mishra" }, U2: { id: "shrishti", name: "Shrishti" } };
const today = "2026-12-29"; // a Tuesday

describe("draftFrom", () => {
  it("reads owner, date and brand from a named line", () => {
    const draft = draftFrom("Shrishti: ads live Friday #skybox", today, people);
    assert.equal(draft.ownerId, "shrishti");
    assert.equal(draft.title, "ads live");
    assert.equal(draft.dueDate, "2027-01-01");
    assert.equal(draft.brand, "skybox");
  });

  it("takes the owner from a leading mention", () => {
    const draft = draftFrom("<@U1> check the invoice tomorrow", today, people);
    assert.equal(draft.ownerId, "hari-om");
    assert.equal(draft.title, "check the invoice");
    assert.equal(draft.dueDate, "2026-12-30");
  });

  it("reads punctuation after a leading mention as part of the address", () => {
    assert.equal(draftFrom("<@U1>: check the invoice", today, people).title, "check the invoice");
  });

  it("finds the named person when the text runs over several lines", () => {
    const draft = draftFrom("Shrishti: do this\nand that", today, people);
    assert.equal(draft.ownerId, "shrishti");
    assert.equal(draft.title, "do this and that");
  });

  it("knows a person by the leading words of their name", () => {
    assert.equal(draftFrom("Hari Om: check the invoice", today, people).ownerId, "hari-om");
  });

  it("leaves the owner empty for a mention of someone unlinked", () => {
    const draft = draftFrom("<@U9> check the invoice", today, people);
    assert.equal(draft.ownerId, null);
    assert.equal(draft.title, "someone check the invoice");
  });

  it("keeps the brand when Slack made the tag a channel link", () => {
    const draft = draftFrom("fix prices &amp; photos <#C1|skybox>", today, people);
    assert.equal(draft.brand, "skybox");
    assert.equal(draft.title, "fix prices & photos");
  });

  it("cuts a long title to 180 characters", () => {
    assert.equal(draftFrom("x".repeat(200), today, people).title.length, 180);
  });

  it("does not cut an emoji in half", () => {
    assert.equal(draftFrom(`${"x".repeat(179)}😀`, today, people).title, "x".repeat(179));
  });
});

describe("cleanTyped", () => {
  const cases: [string, string][] = [
    [" a < b and c > d ", "a < b and c > d"],
    ["type &lt; as is", "type &lt; as is"],
    ["mail a@b.co or @studio", "mail (email removed) or studio"],
    ["read https://a.co/@me/post", "read https://a.co/%40me/post"],
    ["@", ""],
  ];

  for (const [raw, clean] of cases) {
    it(`cleans ${raw}`, () => assert.equal(cleanTyped(raw), clean));
  }
});

describe("cleanText", () => {
  const cases: [string, string][] = [
    ["ask <@U2> and <@U9>", "ask Shrishti and someone"],
    ["see <https://a.co/x|the brief> &amp; reply", "see the brief (https://a.co/x) & reply"],
    ["see <https://a.co/x>", "see https://a.co/x"],
    ["see <http://a.co|a.co>", "see http://a.co"],
    ["read <https://a.co/@me/post>", "read https://a.co/%40me/post"],
    ["mail <mailto:a@b.co|a@b.co> now", "mail (email removed) now"],
    ["mail a.b@c.co.in.", "mail (email removed)."],
    ["find @studio", "find studio"],
    ["3 reels@₹1.5L each, 2 posts@1.50", "3 reels₹1.5L each, 2 posts1.50"],
    ["mail josé.niño@exämple.com or राहुल@उदाहरण.भारत now", "mail (email removed) or (email removed) now"],
    ["see <https://a.co/x/|a.co/x>", "see https://a.co/x/"],
    ["see <https://a.co|https://a.co/>", "see https://a.co"],
    ["post in <#C1|ads>", "post in #ads"],
    ["<!here> <!channel> <!subteam^S1|@design>", "here channel design"],
    ["if a &lt; b &gt; c", "if a < b > c"],
    ["type &amp;lt; here", "type &lt; here"],
    ["keep &lt;@U2&gt; as typed", "keep <U2> as typed"],
  ];

  for (const [raw, clean] of cases) {
    it(`cleans ${raw}`, () => {
      assert.equal(cleanText(raw, people), clean);
      assert.ok(!cleanText(raw, people).includes("@"));
    });
  }
});
