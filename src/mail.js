import nodemailer from 'nodemailer';

export function createMailer({ smtpUrl, mailFrom, transport }) {
  const target = transport || smtpUrl;
  if (!target) return { enabled: false, send() {} };
  const mailer = nodemailer.createTransport(target);
  return {
    enabled: true,
    // Fire and forget: a slow or broken mail server must never break the page.
    send(to, subject, text) {
      mailer
        .sendMail({ from: mailFrom || 'TakeMyBook <hello@takemybook.in>', to, subject, text })
        .catch((err) => console.error('Email could not be sent:', err.message));
    },
  };
}
