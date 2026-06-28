const nodemailer = require('nodemailer');
const sgMail = require('@sendgrid/mail');
const { Resend } = require('resend');

const PROVIDER = (process.env.EMAIL_PROVIDER || 'sendgrid').toLowerCase();

const getGmailTransporter = () => {
  if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS || process.env.EMAIL_PASS === 'your_app_password') {
    return null;
  }

  return nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS
    }
  });
};

const getResendClient = () => {
  if (!process.env.RESEND_API_KEY) {
    return null;
  }

  return new Resend(process.env.RESEND_API_KEY);
};

if (process.env.SENDGRID_API_KEY) {
  sgMail.setApiKey(process.env.SENDGRID_API_KEY);
}

const getProvider = () => PROVIDER;

const formatFrom = (fromEmail, fromName) => {
  if (fromName) {
    return `${fromName} <${fromEmail}>`;
  }

  return fromEmail;
};

const sendMail = async ({ to, subject, html, text, replyTo, headers = {} }) => {
  const fromEmail = process.env.FROM_EMAIL;
  const fromName = process.env.FROM_NAME || 'Bulk Mail Service';

  if (PROVIDER === 'resend') {
    const resend = getResendClient();
    if (!resend) {
      throw new Error('Resend not configured. Set RESEND_API_KEY in .env');
    }

    const { data, error } = await resend.emails.send({
      from: formatFrom(fromEmail, fromName),
      to: Array.isArray(to) ? to : [to],
      subject,
      html,
      text,
      reply_to: replyTo || process.env.REPLY_TO_EMAIL || fromEmail,
      headers: Object.keys(headers).length > 0 ? headers : undefined
    });

    if (error) {
      throw new Error(error.message || 'Resend failed to send email');
    }

    return { success: true, provider: 'resend', id: data?.id };
  }

  if (PROVIDER === 'gmail') {
    const transporter = getGmailTransporter();
    if (!transporter) {
      throw new Error('Gmail not configured. Set EMAIL_USER and EMAIL_PASS (Gmail App Password) in .env');
    }

    await transporter.sendMail({
      from: `"${fromName}" <${fromEmail}>`,
      to,
      subject,
      html,
      text,
      replyTo: replyTo || process.env.REPLY_TO_EMAIL || fromEmail,
      headers
    });
    return { success: true, provider: 'gmail' };
  }

  if (!process.env.SENDGRID_API_KEY) {
    throw new Error('SendGrid not configured. Set SENDGRID_API_KEY or switch EMAIL_PROVIDER');
  }

  await sgMail.send({
    to,
    from: { email: fromEmail, name: fromName },
    replyTo: replyTo || process.env.REPLY_TO_EMAIL || fromEmail,
    subject,
    html,
    text,
    headers,
    trackingSettings: {
      clickTracking: { enable: false },
      openTracking: { enable: false },
      subscriptionTracking: { enable: false }
    },
    mailSettings: {
      sandboxMode: { enable: false }
    }
  });

  return { success: true, provider: 'sendgrid' };
};

module.exports = { sendMail, getProvider };
