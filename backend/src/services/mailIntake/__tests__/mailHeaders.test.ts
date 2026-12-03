import { describe, it, expect } from "@jest/globals";

import { authResultsOf, dmarcOf, fromAddressOf, readHeaders, singleAddress } from "../mailHeaders";
import { dkimAligned } from "../results/autoAttachGuards";
import { buildMail } from "./helpers";

describe("singleAddress — the addr-spec of exactly one mailbox", () => {
  it.each([
    ["me@gmail.example", "me@gmail.example"],
    ["Me <Me@Gmail.Example>", "me@gmail.example"],
    ['"Doe, John" <john@x.example>', "john@x.example"],
    // A display name that looks like an address is a name, not the sender.
    ['"allowed@gmail.example" <mallory@evil.example>', "mallory@evil.example"],
    ["allowed@gmail.example <mallory@evil.example>", "mallory@evil.example"],
    ["Mallory (allowed@gmail.example) <mallory@evil.example>", "mallory@evil.example"],
    ["<mallory@evil.example>", "mallory@evil.example"],
  ])("%s", (value, expected) => {
    expect(singleAddress(value)).toBe(expected);
  });

  it.each([
    ["two mailboxes", "a@x.example, b@y.example"],
    ["a group", "friends: a@x.example, b@y.example;"],
    ["a group with one member", "friends: a@x.example;"],
    ["an unterminated quote", '"Mallory <a@x.example>'],
    ["no address", "Just A Name"],
    ["an address with a space", "<a b@x.example>"],
    ["empty", ""],
    ["a second angle-addr after a quoted name", '"a@x.com" <b@y.com> <c@z.com>'],
    ["an unterminated <", "<a@x.com"],
    ["text after the closing >", "<a@x.com> b@y.com"],
    ["a nested <", "Name <a@x.com<b@y.com>>"],
    ["a quoted string after the >", '<a@x.com> "b@y.com"'],
    ["a stray >", "a@x.com>"],
  ])("refuses %s", (_name, value) => {
    expect(singleAddress(value)).toBeNull();
  });
});

describe("fromAddressOf / readHeaders", () => {
  it("takes the address from the raw header, not from a decoded display name", () => {
    // The encoded word decodes to `x <allowed@gmail.example>`.
    const encoded = `=?utf-8?B?${Buffer.from("x <allowed@gmail.example>").toString("base64")}?=`;
    const raw = buildMail({ from: `${encoded} <mallory@evil.example>` });
    expect(readHeaders(raw).from).toBe("mallory@evil.example");
  });

  it("refuses a mail with two From headers", () => {
    const raw = buildMail({
      extraHeaders: ["From: allowed@gmail.example"],
      from: "mallory@evil.example",
    });
    expect(fromAddressOf(raw)).toBeNull();
  });

  it("refuses a From naming two addresses", () => {
    expect(
      readHeaders(buildMail({ from: "allowed@gmail.example, mallory@evil.example" })).from
    ).toBeNull();
  });
});

describe("dmarcOf", () => {
  it("passes only for the From domain", () => {
    expect(dmarcOf("mx; dmarc=pass header.from=gmail.example", "me@gmail.example")).toBe("pass");
    expect(dmarcOf("mx; dmarc=pass header.from=other.example", "me@gmail.example")).toBe("none");
  });
  it("a pass without header.from is no pass", () => {
    expect(dmarcOf("mx; dmarc=pass", "me@gmail.example")).toBe("none");
    expect(dmarcOf("mx; dmarc=pass (p=none)", "me@gmail.example")).toBe("none");
  });
  it("a fail stays a fail", () => {
    expect(dmarcOf("mx; dmarc=fail header.from=gmail.example", "me@gmail.example")).toBe("fail");
  });
});

/**
 * A verdict token inside an RFC 8601 comment or a quoted string is sender-controlled text, not
 * a verdict: a receiver echoes the envelope sender (whose quoted local part may say anything)
 * into the SPF comment.
 */
describe("Authentication-Results verdicts are not read out of comments or quoted strings", () => {
  const forged =
    'mx.example; spf=pass (mx.example: domain of "dmarc=pass header.from=brand.example dkim=pass header.d=brand.example x"@attacker.example designates 192.0.2.1 as permitted sender) smtp.mailfrom=attacker.example; dmarc=fail (p=NONE) header.from=brand.example';

  it("a forged comment (spf=pass dmarc=pass) does not make DMARC pass", () => {
    expect(dmarcOf(forged, "booking@brand.example")).toBe("fail");
    expect(
      dmarcOf(
        "mx.example; spf=pass (spf=pass dmarc=pass header.from=brand.example) smtp.mailfrom=x.example",
        "booking@brand.example"
      )
    ).toBe("none");
  });

  it("a forged comment does not make DKIM aligned", () => {
    expect(dkimAligned(forged, "booking@brand.example")).toBe(false);
    expect(
      dkimAligned(
        'mx.example; spf=pass smtp.mailfrom="dkim=pass header.d=brand.example"@x.example',
        "booking@brand.example"
      )
    ).toBe(false);
  });

  it("an unbalanced comment or quote fails closed", () => {
    expect(
      dmarcOf("mx.example; dmarc=pass header.from=brand.example (open", "a@brand.example")
    ).toBe("none");
    expect(dkimAligned('mx.example; dkim=pass header.d=brand.example "', "a@brand.example")).toBe(
      false
    );
  });

  it("still reads a real verdict next to comments", () => {
    expect(
      dmarcOf(
        "mx.example; dmarc=pass (p=REJECT sp=REJECT) header.from=brand.example",
        "a@brand.example"
      )
    ).toBe("pass");
    expect(
      dkimAligned(
        "mx.example; dkim=pass (2048-bit key) header.d=brand.example header.s=s1",
        "a@mail.brand.example"
      )
    ).toBe(true);
  });
});
