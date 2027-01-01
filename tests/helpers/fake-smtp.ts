/**
 * A mail server of the test's own on 127.0.0.1, so the real form action can send
 * through the real nodemailer without a real mailbox. It speaks the few commands
 * nodemailer needs and lets a test refuse a recipient or the message itself.
 */
import { createServer, type Socket } from "node:net";
import type { AddressInfo } from "node:net";

export interface ReceivedMail {
  from: string;
  to: string[];
  data: string;
}

export interface FakeSmtpOptions {
  /** Full reply line for a recipient to refuse, or undefined to accept it. */
  refuseRecipient?: (address: string) => string | undefined;
  /** Full reply line after the message was transferred, or undefined to accept it. */
  refuseMessage?: (mail: ReceivedMail) => string | undefined;
}

export interface FakeSmtp {
  port: number;
  mails: ReceivedMail[];
  close: () => Promise<void>;
}

const ADDRESS_RE = /<([^>]*)>/;

export async function startFakeSmtp(options: FakeSmtpOptions = {}): Promise<FakeSmtp> {
  const mails: ReceivedMail[] = [];
  const sockets = new Set<Socket>();

  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());

    const reply = (line: string) => socket.write(`${line}\r\n`);
    let mail: ReceivedMail = { from: "", to: [], data: "" };
    let inData = false;
    let buffer = "";

    socket.setEncoding("utf8");
    reply("220 fake.test ESMTP");

    socket.on("data", (chunk: string) => {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf("\r\n")) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);

        if (inData) {
          if (line !== ".") {
            mail.data += `${line}\n`;
            continue;
          }
          inData = false;
          const refusal = options.refuseMessage?.(mail);
          if (!refusal) mails.push(mail);
          mail = { from: "", to: [], data: "" };
          reply(refusal ?? "250 2.0.0 queued");
          continue;
        }

        const command = line.toUpperCase();
        if (command.startsWith("EHLO")) {
          reply("250-fake.test");
          reply("250 AUTH PLAIN");
        } else if (command.startsWith("AUTH")) {
          reply("235 2.7.0 accepted");
        } else if (command.startsWith("MAIL FROM")) {
          mail = { from: ADDRESS_RE.exec(line)?.[1] ?? "", to: [], data: "" };
          reply("250 2.1.0 ok");
        } else if (command.startsWith("RCPT TO")) {
          const address = ADDRESS_RE.exec(line)?.[1] ?? "";
          const refusal = options.refuseRecipient?.(address);
          if (!refusal) mail.to.push(address);
          reply(refusal ?? "250 2.1.5 ok");
        } else if (command === "DATA") {
          inData = true;
          reply("354 go ahead");
        } else if (command === "QUIT") {
          reply("221 2.0.0 bye");
          socket.end();
        } else {
          reply("250 2.0.0 ok");
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  return {
    port: (server.address() as AddressInfo).port,
    mails,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
