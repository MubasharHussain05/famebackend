const { sendMail } = require('./emailProvider');
const { logger, metrics } = require('../config/monitoring');

const sendEmail = async (to, subject, text, html, options = {}) => {
  const startTime = Date.now();

  try {
    await sendMail({
      to,
      subject,
      text,
      html,
      replyTo: process.env.REPLY_TO_EMAIL || process.env.FROM_EMAIL,
      headers: {
        'List-Unsubscribe': `<${process.env.APP_BASE_URL}/unsubscribe?email=${encodeURIComponent(Array.isArray(to) ? to[0] : to)}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        'X-Entity-Ref-ID': Date.now().toString()
      }
    });
    const duration = Date.now() - startTime;
    
    // Update metrics
    metrics.emails.sent++;
    
    logger.info('Email sent successfully', {
      to: Array.isArray(to) ? to.length + ' recipients' : to,
      subject,
      duration: `${duration}ms`
    });
    
    return { success: true };
  } catch (error) {
    const duration = Date.now() - startTime;
    
    // Update metrics
    metrics.emails.failed++;
    
    logger.error('Error sending email', {
      to: Array.isArray(to) ? to.length + ' recipients' : to,
      subject,
      error: error.message,
      duration: `${duration}ms`
    });
    
    return { success: false, error: error.message };
  }
};

module.exports = { sendEmail };