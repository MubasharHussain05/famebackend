const Campaign = require('../models/Campaign');
const Contact = require('../models/Contact');
const Template = require('../models/Template');
const { sendMail } = require('../services/emailProvider');
const { processCampaignInBatches, isCampaignActive, getBatchConfig } = require('../services/campaignSender');

exports.sendCampaign = async (req, res) => {
  try {
    const { id: campaignId } = req.params;
    const campaign = await Campaign.findOne({ 
      _id: campaignId, 
      userId: req.user.userId 
    }).populate('templateId');
    
    if (!campaign) {
      return res.status(404).json({ message: 'Campaign not found' });
    }

    if (!campaign.templateId) {
      return res.status(400).json({ message: 'Campaign template not found' });
    }

    // Get contacts based on segment for this user
    let contactQuery = { 
      status: 'subscribed',
      userId: req.user.userId
    };
    if (campaign.segment !== 'all') {
      contactQuery.segment = campaign.segment;
    }
    
    const contacts = await Contact.find(contactQuery);
    
    if (contacts.length === 0) {
      return res.status(400).json({ message: 'No subscribed contacts found for this segment' });
    }

    if (campaign.status === 'sending' || isCampaignActive(campaignId)) {
      return res.status(409).json({ message: 'Campaign is already being sent' });
    }

    const batchConfig = getBatchConfig(campaign);

    campaign.status = 'sending';
    campaign.totalRecipients = contacts.length;
    campaign.sentCount = 0;
    campaign.bounceCount = 0;
    campaign.errorCount = 0;
    await campaign.save();

    processCampaignInBatches(campaignId, req.user.userId).catch((error) => {
      console.error('Background campaign send error:', error.message);
    });

    res.status(202).json({
      message: 'Campaign started — emails will be sent in batches',
      campaign,
      batchConfig: {
        totalRecipients: contacts.length,
        batchSize: batchConfig.batchSize,
        sendRatePerHour: batchConfig.sendRate,
        delayPerEmailSeconds: Math.round(batchConfig.delayPerEmailMs / 1000),
        delayBetweenBatchesMinutes: Math.round(batchConfig.batchDelayMs / 60000),
        totalBatches: Math.ceil(contacts.length / batchConfig.batchSize),
        pollStatusAt: `/api/email/delivery-status/${campaignId}`
      }
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.sendTestEmail = async (req, res) => {
  try {
    const { templateId, testEmail } = req.body;
    const template = await Template.findOne({ 
      _id: templateId, 
      userId: req.user.userId 
    });
    
    if (!template) {
      return res.status(404).json({ message: 'Template not found' });
    }

    await sendMail({
      to: testEmail,
      subject: `[TEST] ${template.subject}`,
      html: template.htmlContent,
      text: template.textContent
    });
    res.json({ message: 'Test email sent successfully' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.sendPersonalizedTestEmail = async (req, res) => {
  try {
    const { templateId, contactId, testEmail } = req.body;
    const template = await Template.findOne({ 
      _id: templateId, 
      userId: req.user.userId 
    });
    const contact = await Contact.findOne({ 
      _id: contactId, 
      userId: req.user.userId 
    });
    
    if (!template) {
      return res.status(404).json({ message: 'Template not found' });
    }
    
    if (!contact) {
      return res.status(404).json({ message: 'Contact not found' });
    }

    // Personalize content with contact data
    let htmlContent = template.htmlContent;
    let textContent = template.textContent || '';
    let subject = template.subject;
    
    // Replace placeholders with contact data
    const replacements = {
      '{{firstName}}': contact.firstName || '',
      '{{lastName}}': contact.lastName || '',
      '{{email}}': contact.email || '',
      '{{segment}}': contact.segment || 'general'
    };
    
    Object.entries(replacements).forEach(([placeholder, value]) => {
      htmlContent = htmlContent.replace(new RegExp(placeholder, 'g'), value);
      textContent = textContent.replace(new RegExp(placeholder, 'g'), value);
      subject = subject.replace(new RegExp(placeholder, 'g'), value);
    });

    await sendMail({
      to: testEmail,
      subject: `[TEST] ${subject}`,
      html: htmlContent,
      text: textContent
    });
    res.json({ 
      message: 'Personalized test email sent successfully',
      personalizedWith: {
        contactId: contact._id,
        firstName: contact.firstName,
        lastName: contact.lastName,
        email: contact.email,
        segment: contact.segment
      }
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.validateSendGridConfig = async (req, res) => {
  try {
    if (process.env.EMAIL_PROVIDER === 'resend') {
      if (!process.env.RESEND_API_KEY) {
        return res.status(400).json({ valid: false, message: 'RESEND_API_KEY is not set' });
      }
      return res.json({
        valid: true,
        message: 'Resend configuration is valid',
        provider: 'resend',
        from: process.env.FROM_EMAIL
      });
    }

    if (process.env.EMAIL_PROVIDER === 'gmail') {
      const transporter = require('nodemailer').createTransport({
        service: 'gmail',
        auth: {
          user: process.env.EMAIL_USER,
          pass: process.env.EMAIL_PASS
        }
      });
      await transporter.verify();
      return res.json({ valid: true, message: 'Gmail SMTP configuration is valid', provider: 'gmail' });
    }

    const sgMail = require('@sendgrid/mail');
    sgMail.setApiKey(process.env.SENDGRID_API_KEY);

    await sgMail.send({
      to: 'test@example.com',
      from: process.env.FROM_EMAIL || 'mubasharhussain26a@gmail.com',
      subject: 'SendGrid Configuration Test',
      text: 'This is a test message to validate SendGrid configuration.',
      mailSettings: {
        sandboxMode: { enable: true }
      }
    });

    res.json({ valid: true, message: 'SendGrid configuration is valid', provider: 'sendgrid' });
  } catch (error) {
    res.status(400).json({ valid: false, message: error.message });
  }
};

exports.getDeliveryStatus = async (req, res) => {
  try {
    const { campaignId } = req.params;
    const campaign = await Campaign.findOne({
      _id: campaignId,
      userId: req.user.userId
    });

    if (!campaign) {
      return res.status(404).json({ message: 'Campaign not found' });
    }

    const progress = campaign.totalRecipients > 0
      ? Math.round((campaign.sentCount / campaign.totalRecipients) * 100)
      : 0;

    res.json({
      campaign,
      progress: {
        percent: progress,
        sent: campaign.sentCount,
        total: campaign.totalRecipients,
        failed: campaign.errorCount,
        isActive: isCampaignActive(campaignId)
      }
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};