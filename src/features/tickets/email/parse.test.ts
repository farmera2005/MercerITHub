import { describe, expect, it } from "vitest";
import { htmlToText } from "../text";
import {
  buildMime,
  cleanEmailHtml,
  messageIds,
  skipReason,
  subjectFor,
  textToHtml,
  ticketKeyInSubject,
  titleFromSubject,
} from "./parse";

const text = (html: string) => htmlToText(cleanEmailHtml(html).html);

describe("subjects and Message-IDs", () => {
  it("finds the ticket key, whatever the client did to the subject", () => {
    expect(ticketKeyInSubject("RE: [INC-000123] Monitor flickers")).toBe("INC-000123");
    expect(ticketKeyInSubject("AW: Fwd: [req-42] New laptop")).toBe("REQ-000042");
    expect(ticketKeyInSubject("INC-000123 without brackets")).toBeNull();
    expect(ticketKeyInSubject("Printer jammed")).toBeNull();
  });

  it("writes the key once, and titles new tickets without Re:/FW:", () => {
    expect(subjectFor("INC-000123", "Monitor flickers")).toBe("[INC-000123] Monitor flickers");
    expect(subjectFor("INC-000123", "[INC-000123] Monitor flickers", { reply: true })).toBe(
      "Re: [INC-000123] Monitor flickers",
    );
    expect(titleFromSubject("RE: FW:  Printer on floor 2 jammed")).toBe("Printer on floor 2 jammed");
    expect(titleFromSubject("Re: [INC-000001] VPN")).toBe("VPN");
    expect(titleFromSubject("  ")).toBe("(no subject)");
  });

  it("reads In-Reply-To and References lists", () => {
    expect(messageIds("<a@x.com> <b.c@y.org>\r\n <d@z>")).toEqual(["<a@x.com>", "<b.c@y.org>", "<d@z>"]);
    expect(messageIds(null)).toEqual([]);
  });
});

describe("what isn't a ticket", () => {
  const mailbox = "helpdesk@mercerlandmark.com";
  const msg = (over: Partial<{ from: string; subject: string; headers: Array<{ name: string; value: string }> }>) => ({
    from: "riley@mercerlandmark.com",
    subject: "Printer jammed",
    headers: [],
    ...over,
  });

  it("lets ordinary mail through", () => {
    expect(skipReason(msg({}), mailbox)).toBeNull();
    expect(skipReason(msg({ headers: [{ name: "Auto-Submitted", value: "no" }] }), mailbox)).toBeNull();
  });

  it("skips out-of-office and other automatic replies", () => {
    for (const m of [
      msg({ subject: "Automatic reply: [INC-000123] Monitor flickers" }),
      msg({ subject: "Out of Office: Printer" }),
      msg({ headers: [{ name: "Auto-Submitted", value: "auto-replied" }] }),
      msg({ headers: [{ name: "X-Auto-Response-Suppress", value: "All" }] }),
      msg({ headers: [{ name: "Precedence", value: "auto_reply" }] }),
    ]) {
      expect(skipReason(m, mailbox)?.status).toBe("IGNORED_AUTO_REPLY");
    }
  });

  it("skips bounces", () => {
    expect(skipReason(msg({ from: "MAILER-DAEMON@mx.example.com" }), mailbox)?.status).toBe("IGNORED_BOUNCE");
    expect(skipReason(msg({ subject: "Undeliverable: [INC-000123] Monitor" }), mailbox)?.status).toBe("IGNORED_BOUNCE");
    expect(
      skipReason(
        msg({
          headers: [{ name: "Content-Type", value: 'multipart/report; report-type=delivery-status; boundary="x"' }],
        }),
        mailbox,
      )?.status,
    ).toBe("IGNORED_BOUNCE");
  });

  it("never takes in its own mail", () => {
    expect(skipReason(msg({ from: "HelpDesk@MercerLandmark.com" }), mailbox)?.status).toBe("IGNORED_LOOP");
    expect(skipReason(msg({ headers: [{ name: "X-ITHub", value: "1" }] }), mailbox)?.status).toBe("IGNORED_LOOP");
  });
});

describe("cutting quoted history and signatures", () => {
  it("Outlook on the web / new Outlook", () => {
    const html = `<div class="elementToProof" style="font-family: Aptos, sans-serif;">Thanks, that fixed it.</div>
      <div class="elementToProof"><br></div>
      <div id="Signature"><p>Riley Requester<br>Grain Accounting | Mercer Landmark<br>419-555-0100</p></div>
      <div id="appendonsend"></div>
      <hr style="display:inline-block;width:98%" tabindex="-1">
      <div id="divRplyFwdMsg" dir="ltr"><font face="Calibri, sans-serif" style="font-size:11pt"><b>From:</b> IT Help Desk &lt;helpdesk@mercerlandmark.com&gt;<br><b>Sent:</b> Monday, December 1, 2026 9:14 AM<br><b>To:</b> Riley Requester<br><b>Subject:</b> RE: [INC-000123] Monitor flickers</font><div>&nbsp;</div></div>
      <div><p>Which monitor model is it?</p></div>`;
    const r = cleanEmailHtml(html);
    expect(r.cut).toBe(true);
    expect(htmlToText(r.html)).toBe("Thanks, that fixed it.");
  });

  it("Outlook for Windows (Word HTML)", () => {
    const html = `<div class=WordSection1><p class=MsoNormal>It&#8217;s a Dell P2422H.<o:p></o:p></p>
      <p class=MsoNormal><o:p>&nbsp;</o:p></p>
      <p class=MsoNormal>Pat Jones<o:p></o:p></p>
      <p class=MsoNormal><o:p>&nbsp;</o:p></p>
      <div><div style='border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0in 0in 0in'><p class=MsoNormal><b>From:</b> IT Help Desk &lt;helpdesk@mercerlandmark.com&gt; <br><b>Sent:</b> Monday, December 1, 2026 9:14 AM<br><b>To:</b> Pat Jones &lt;pat@mercerlandmark.com&gt;<br><b>Subject:</b> RE: [INC-000123] Monitor flickers<o:p></o:p></p></div></div>
      <p class=MsoNormal>Which monitor model is it?<o:p></o:p></p></div>`;
    expect(text(html)).toBe("It’s a Dell P2422H.\n\nPat Jones");
  });

  it("Gmail", () => {
    const html = `<div dir="ltr">Yes, it still happens after a restart.<br clear="all"><div><br></div><span class="gmail_signature_prefix">-- </span><br><div dir="ltr" class="gmail_signature">Pat<br>Celina elevator</div></div><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Mon, Dec 1, 2026 at 9:14 AM IT Help Desk &lt;<a href="mailto:helpdesk@mercerlandmark.com">helpdesk@mercerlandmark.com</a>&gt; wrote:<br></div><blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex"><div>Did a restart help?</div></blockquote></div>`;
    expect(text(html)).toBe("Yes, it still happens after a restart.");
  });

  it("Apple Mail and iPhone", () => {
    const html = `<html><head></head><body style="word-wrap: break-word;">Restarted and it works now.<br><br><div>Sent from my iPhone</div><div><br><blockquote type="cite"><div>On Dec 1, 2026, at 9:14 AM, IT Help Desk &lt;helpdesk@mercerlandmark.com&gt; wrote:</div><br class="Apple-interchange-newline"><div>Please restart the laptop.</div></blockquote></div><br></body></html>`;
    expect(text(html)).toBe("Restarted and it works now.");
  });

  it("plain text replies (as Graph turns them into HTML)", () => {
    const html = `<div class="PlainText">The VPN dropped again at 10:05.<br><br>-----Original Message-----<br>From: IT Help Desk<br>Sent: Monday, December 1, 2026 9:14 AM<br>Subject: [INC-000124] VPN<br><br>When did it last drop?</div>`;
    expect(text(html)).toBe("The VPN dropped again at 10:05.");
    const quoted = `<div>Still broken.<br><br>On Mon, Dec 1, 2026 at 9:14 AM, IT Help Desk wrote:<br>&gt; Is it fixed?<br>&gt; Thanks</div>`;
    expect(text(quoted)).toBe("Still broken.");
    const signed = `<div>Thanks!<br>-- <br>Kim<br>Grain merchandising</div>`;
    expect(text(signed)).toBe("Thanks!");
  });

  it("keeps a message that is only a forward, and leaves new mail alone", () => {
    const forward = `<div>---------- Forwarded message ---------<br>From: Vendor &lt;support@vendor.com&gt;<br>Date: Mon<br>Subject: License renewal<br><br>Your license expires soon.</div>`;
    const r = cleanEmailHtml(forward);
    expect(r.cut).toBe(false);
    expect(htmlToText(r.html)).toContain("Your license expires soon.");
    const plain = `<p>The printer on floor 2 is jammed.</p><p>From the front office, Kim</p>`;
    expect(cleanEmailHtml(plain)).toEqual({ html: plain, cut: false });
  });

  it("keeps images at the end of a message", () => {
    const html = `<p>See this:</p><p><img src="/api/files/1"></p><div><br></div>`;
    expect(cleanEmailHtml(html).html).toBe(`<p>See this:</p><p><img src="/api/files/1"></p>`);
  });

  it("turns a text-only email into paragraphs", () => {
    expect(textToHtml("Hi,\r\n\r\nThe <printer> is jammed.\nFloor 2.")).toBe(
      "<p>Hi,</p><p>The &lt;printer&gt; is jammed.<br>Floor 2.</p>",
    );
  });
});

describe("outgoing MIME", () => {
  it("carries our Message-ID, threading headers and loop markers", () => {
    const mime = buildMime({
      from: { name: "IT Help Desk", address: "helpdesk@mercerlandmark.com" },
      to: [{ name: "Riley Requester", address: "riley@mercerlandmark.com" }],
      cc: [{ address: "pat@mercerlandmark.com" }],
      subject: "Re: [INC-000123] Monitor flickers — Celina",
      html: "<p>Which monitor model is it?</p>",
      text: "Which monitor model is it?",
      messageId: "<0193c5a1.abc@ithub.mercerlandmark.com>",
      inReplyTo: "<orig@mail.gmail.com>",
      references: ["<first@x>", "<orig@mail.gmail.com>"],
      date: new Date("2026-12-01T14:14:00Z"),
    });
    const head = mime.split("\r\n\r\n")[0]!;
    expect(head).toContain('From: "IT Help Desk" <helpdesk@mercerlandmark.com>');
    expect(head).toContain('To: "Riley Requester" <riley@mercerlandmark.com>');
    expect(head).toContain("Cc: pat@mercerlandmark.com");
    expect(head).toContain(
      `Subject: =?UTF-8?B?${Buffer.from("Re: [INC-000123] Monitor flickers — Celina").toString("base64")}?=`,
    );
    expect(head).toContain("Message-ID: <0193c5a1.abc@ithub.mercerlandmark.com>");
    expect(head).toContain("In-Reply-To: <orig@mail.gmail.com>");
    expect(head).toContain("References: <first@x> <orig@mail.gmail.com>");
    expect(head).toContain("X-ITHub: 1");
    expect(head).toContain("X-Auto-Response-Suppress: All");
    expect(head).toContain("Date: Tue, 01 Dec 2026 14:14:00 +0000");
    expect(mime).toContain(Buffer.from("<p>Which monitor model is it?</p>").toString("base64"));
  });
});
