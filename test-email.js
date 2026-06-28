require('dotenv').config();
const { sendMail, getProvider } = require('./services/emailProvider');

const testEmail = async () => {
  const to = 'abdullah.dev11112@gmail.com';

  try {
    console.log(`🚀 Sending test email via ${getProvider()}...`);
    await sendMail({
      to,
      subject: 'Test Email from Bulk Mail Service',
      text: 'This is a test email to verify email configuration.',
      html: '<h1>Test Email</h1><p>This is a test email to verify email configuration.</p>'
    });
    console.log('✅ Email sent successfully!');
    console.log('📧 Check your inbox at:', to);
  } catch (error) {
    console.error('❌ Error sending email:');
    console.error('Message:', error.message);

    if (error.response?.body) {
      console.error('Response Body:', JSON.stringify(error.response.body, null, 2));
    }
  }
};

testEmail();
