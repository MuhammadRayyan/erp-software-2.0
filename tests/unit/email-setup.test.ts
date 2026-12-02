import { test } from "node:test";
import assert from "node:assert/strict";
import { describeSendFailure, describeSmtpError } from "@/modules/email/smtp-errors";
import { detectEmailProvider, getEmailProvider } from "@/modules/email/email-providers";

const ctx = { host: "smtp.example.com", port: 587, secure: false, user: "billing@example.com" };

test("describeSmtpError maps mail-server failures to the check that failed", () => {
  const auth = describeSmtpError(
    Object.assign(new Error("Invalid login: 535 5.7.8 Username and Password not accepted"), { code: "EAUTH", responseCode: 535 }),
    ctx,
    "connect",
  );
  assert.equal(auth.stage, "sign-in");
  assert.match(auth.message, /rejected the sign-in for billing@example.com/);
  assert.match(auth.detail, /535/);

  const microsoft = describeSmtpError(
    new Error("535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Tenant."),
    ctx,
    "connect",
  );
  assert.equal(microsoft.stage, "sign-in");
  assert.match(microsoft.message, /Authenticated SMTP is turned off/);

  const gmail = describeSmtpError(new Error("534-5.7.9 Application-specific password required."), ctx, "connect");
  assert.match(gmail.message, /app password/);

  const dns = describeSmtpError(new Error('SMTP host "smtp.exmaple.com" could not be resolved.'), ctx, "server");
  assert.equal(dns.stage, "server");
  assert.match(dns.message, /could not be found/);

  const privateHost = describeSmtpError(
    new Error("SMTP host must be a public mail server; private, loopback, and link-local addresses are not allowed."),
    ctx,
    "server",
  );
  assert.equal(privateHost.stage, "server");
  assert.match(privateHost.message, /private or local network/);

  const tls = describeSmtpError(new Error("routines:ssl3_get_record:wrong version number"), ctx, "connect");
  assert.equal(tls.stage, "connect");
  assert.match(tls.message, /security setting doesn’t match the port/);

  const refused = describeSmtpError(Object.assign(new Error("connect ECONNREFUSED 1.2.3.4:587"), { code: "ESOCKET" }), ctx, "connect");
  assert.equal(refused.stage, "connect");
  assert.match(refused.message, /refused the connection/);

  const sendAs = describeSmtpError(new Error("554 5.2.252 SendAsDenied; not allowed to send as x@y.com"), ctx, "send");
  assert.equal(sendAs.stage, "send");
  assert.match(sendAs.message, /“From” address/);

  const unknown = describeSmtpError(new Error("something odd"), ctx, "send");
  assert.equal(unknown.stage, "send");
  assert.match(unknown.message, /Signed in successfully/);
});

test("email providers fill server details and are recognised from saved settings", () => {
  assert.deepEqual(
    [getEmailProvider("google").host, getEmailProvider("google").port, getEmailProvider("google").secure],
    ["smtp.gmail.com", 587, false],
  );
  assert.equal(getEmailProvider("hostinger").secure, true);
  assert.equal(getEmailProvider("ses").usernameIsEmail, false);
  assert.equal(detectEmailProvider("smtp.office365.com").id, "microsoft");
  assert.equal(detectEmailProvider("email-smtp.eu-west-1.amazonaws.com").id, "ses");
  assert.equal(detectEmailProvider("smtp.zoho.eu").id, "zoho");
  assert.equal(detectEmailProvider("mail.mycompany.ae").id, "other");
  assert.equal(detectEmailProvider(null).id, "other");
});

test("describeSendFailure gives a plain reason for a failed document email", () => {
  assert.match(describeSendFailure("getaddrinfo ENOTFOUND smtp.example.com", ctx), /could not be found/);
  assert.match(describeSendFailure("Invalid login: 535 5.7.8 Authentication failed", ctx), /rejected the sign-in/);
  // Unknown errors never mention the connection test.
  assert.equal(describeSendFailure("something odd", ctx), "The mail server didn't accept the message.");
  assert.equal(describeSendFailure(null, ctx), "The mail server didn't accept the message.");
});
