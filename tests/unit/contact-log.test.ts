/**
 * A failed send may leave an error code in the server log, never the visitor
 * (planning#5012). The real form action sends through the real nodemailer to a mail
 * server of the test's own; what the action writes to the console is rendered the way
 * Node prints it, so an error object handed to console.error shows its fields here too.
 *
 * Run: npm run test:unit
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { format } from "node:util";

import { sendContact } from "../../src/app/actions/inquiry";
import { CONTACT_INITIAL_STATE, type ContactState } from "../../src/app/actions/inquiry-state";
import { KONTAKT } from "../../src/lib/kontakt-config";
import { mailErrorCodes } from "../../src/lib/mail-error";
import { startFakeSmtp, type FakeSmtpOptions, type ReceivedMail } from "../helpers/fake-smtp";

const VISITOR = {
  name: "Erika Beispielfrau",
  email: "erika.beispielfrau@besucher.example",
  message: "Vertrauliches Anliegen zur Werkshalle Nord.",
};
const OWNER = KONTAKT.empfaenger;

const LOG_METHODS = ["debug", "error", "info", "log", "warn"] as const;

interface Run {
  state: ContactState;
  log: string[];
  mails: ReceivedMail[];
}

async function submit(smtpOptions: FakeSmtpOptions, recipient = OWNER): Promise<Run> {
  const smtp = await startFakeSmtp(smtpOptions);
  const settings = { ...KONTAKT };
  const env = { pass: process.env.SMTP_PASS, turnstile: process.env.TURNSTILE_SECRET_KEY };
  const methods = LOG_METHODS.map((name) => [name, console[name]] as const);
  const log: string[] = [];

  Object.assign(KONTAKT, { smtpHost: "127.0.0.1", smtpPort: smtp.port, empfaenger: recipient });
  process.env.SMTP_PASS = "only-for-the-fake-server";
  delete process.env.TURNSTILE_SECRET_KEY;
  for (const name of LOG_METHODS) console[name] = (...args: unknown[]) => void log.push(format(...args));

  try {
    const form = new FormData();
    for (const [field, value] of Object.entries(VISITOR)) form.set(field, value);
    const state = await sendContact(CONTACT_INITIAL_STATE, form);
    return { state, log, mails: smtp.mails };
  } finally {
    for (const [name, method] of methods) console[name] = method;
    Object.assign(KONTAKT, settings);
    if (env.pass === undefined) delete process.env.SMTP_PASS;
    else process.env.SMTP_PASS = env.pass;
    if (env.turnstile !== undefined) process.env.TURNSTILE_SECRET_KEY = env.turnstile;
    await smtp.close();
  }
}

/** The whole log is searched; the action's own lines are also compared word for word. */
function assertLog(log: string[], expected: string[]) {
  const all = log.join("\n");
  for (const [field, value] of Object.entries(VISITOR)) {
    assert.ok(!all.includes(value), `the visitor's ${field} is in the log:\n${all}`);
  }
  assert.ok(!all.includes("@"), `an address is in the log:\n${all}`);
  assert.deepEqual(
    log.filter((line) => line.startsWith("[neckarshore Contact]")),
    expected,
  );
}

const ERROR_STATE: ContactState = {
  status: "error",
  message:
    "Die Nachricht konnte gerade nicht übermittelt werden. Bitte schreiben Sie mir direkt an info@neckarshore.ai.",
  values: VISITOR,
};

test("both mails arrive: success, and nothing in the log", async () => {
  const { state, log, mails } = await submit({});
  assert.deepEqual(state, { status: "success" });
  assert.deepEqual(mails.map((mail) => mail.to), [[OWNER], [VISITOR.email]]);
  assertLog(log, []);
});

test("the owner's mail, recipient refused: the log names the codes only", async () => {
  const { state, log, mails } = await submit({
    refuseRecipient: (address) =>
      address === OWNER ? `550 5.7.1 <${address}> refuses mail for <${VISITOR.email}>` : undefined,
  });
  assert.deepEqual(state, ERROR_STATE);
  assert.equal(mails.length, 0);
  assertLog(log, ["[neckarshore Contact] owner mail failed: EENVELOPE/550"]);
});

test("the owner's mail, message refused with a quote from it: the log names the codes only", async () => {
  const { state, log } = await submit({
    refuseMessage: () => `554 5.7.1 spam from ${VISITOR.email}: ${VISITOR.message}`,
  });
  assert.deepEqual(state, ERROR_STATE);
  assertLog(log, ["[neckarshore Contact] owner mail failed: EMESSAGE/554"]);
});

test("the owner's mail, one of two recipients refused: the log names the codes only", async () => {
  const second = "zweites-postfach@neckarshore.example";
  const { state, log } = await submit(
    {
      refuseRecipient: (address) =>
        address === second ? `550 5.1.1 <${address}> unknown, sent for ${VISITOR.email}` : undefined,
    },
    `${OWNER}, ${second}`,
  );
  assert.deepEqual(state, ERROR_STATE);
  assertLog(log, ["[neckarshore Contact] owner mail refused for some recipients: EENVELOPE/550"]);
});

test("the confirmation, visitor's address refused: still success, the log names the codes only", async () => {
  const { state, log, mails } = await submit({
    refuseRecipient: (address) =>
      address === VISITOR.email ? `550 5.1.1 <${address}>: user unknown` : undefined,
  });
  assert.deepEqual(state, { status: "success" });
  assert.deepEqual(mails.map((mail) => mail.to), [[OWNER]]);
  assertLog(log, ["[neckarshore Contact] confirmation copy failed: EENVELOPE/550"]);
});

test("an error without usable codes is called unknown, not quoted", () => {
  assert.equal(mailErrorCodes(new Error(`no route for ${VISITOR.email}`)), "unknown");
  assert.equal(mailErrorCodes(VISITOR.email), "unknown");
  assert.equal(mailErrorCodes(null), "unknown");
  assert.equal(mailErrorCodes({ code: VISITOR.email, responseCode: VISITOR.email }), "unknown");
  assert.equal(mailErrorCodes({ code: "ECONNREFUSED" }), "ECONNREFUSED");
});
