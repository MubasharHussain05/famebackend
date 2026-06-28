const { sendMail } = require('./emailProvider');
const Campaign = require('../models/Campaign');
const Contact = require('../models/Contact');
const EmailEvent = require('../models/EmailEvent');
const { logger } = require('../config/monitoring');

const activeCampaigns = new Set();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const personalizeContent = (htmlContent, textContent, contact) => {
  const replacements = {
    '{{firstName}}': contact.firstName || '',
    '{{lastName}}': contact.lastName || '',
    '{{email}}': contact.email || '',
    '{{segment}}': contact.segment || 'general'
  };

  let html = htmlContent;
  let text = textContent || '';

  Object.entries(replacements).forEach(([placeholder, value]) => {
    html = html.replace(new RegExp(placeholder, 'g'), value);
    text = text.replace(new RegExp(placeholder, 'g'), value);
  });

  return { html, text };
};

const getBatchConfig = (campaign) => {
  const sendRate = campaign.settings?.sendRate || 100;
  const batchSize = parseInt(process.env.EMAIL_BATCH_SIZE, 10) || 50;
  const batchDelayMs = parseInt(process.env.EMAIL_BATCH_DELAY_MS, 10) || 10 * 60 * 1000;
  const delayPerEmailMs = Math.ceil(3600000 / Math.max(sendRate, 1));

  return { sendRate, batchSize, batchDelayMs, delayPerEmailMs };
};

const buildMessage = (contact, campaign, html, text) => ({
  to: contact.email,
  subject: campaign.subject,
  html,
  text,
  headers: {
    'List-Unsubscribe': `<${process.env.APP_BASE_URL}/unsubscribe?email=${encodeURIComponent(contact.email)}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
  }
});

const isCampaignActive = (campaignId) => activeCampaigns.has(campaignId.toString());

const processCampaignInBatches = async (campaignId, userId) => {
  const campaignKey = campaignId.toString();

  if (activeCampaigns.has(campaignKey)) {
    return;
  }

  activeCampaigns.add(campaignKey);

  let failureCount = 0;

  try {
    const campaign = await Campaign.findOne({ _id: campaignId, userId }).populate('templateId');

    if (!campaign || !campaign.templateId) {
      throw new Error('Campaign or template not found');
    }

    let contactQuery = {
      status: 'subscribed',
      userId
    };

    if (campaign.segment !== 'all') {
      contactQuery.segment = campaign.segment;
    }

    const contacts = await Contact.find(contactQuery);
    const { batchSize, batchDelayMs, delayPerEmailMs, sendRate } = getBatchConfig(campaign);
    const totalBatches = Math.ceil(contacts.length / batchSize);

    logger.info('Starting batch campaign send', {
      campaignId,
      totalRecipients: contacts.length,
      batchSize,
      totalBatches,
      sendRate,
      delayPerEmailMs,
      batchDelayMs
    });

    for (let i = 0; i < contacts.length; i += batchSize) {
      const currentCampaign = await Campaign.findById(campaignId);

      if (!currentCampaign) {
        logger.warn('Campaign deleted during send', { campaignId });
        return;
      }

      if (currentCampaign.status === 'paused') {
        logger.info('Campaign paused during send', { campaignId });
        return;
      }

      const batch = contacts.slice(i, i + batchSize);
      const batchNumber = Math.floor(i / batchSize) + 1;

      logger.info(`Processing batch ${batchNumber}/${totalBatches}`, {
        campaignId,
        batchSize: batch.length
      });

      for (const contact of batch) {
        try {
          const { html, text } = personalizeContent(
            campaign.templateId.htmlContent,
            campaign.templateId.textContent,
            contact
          );

          await sendMail(buildMessage(contact, campaign, html, text));

          await EmailEvent.create({
            campaignId: campaign._id,
            contactId: contact._id,
            eventType: 'sent'
          });

          await Campaign.findByIdAndUpdate(campaignId, { $inc: { sentCount: 1 } });
        } catch (error) {
          failureCount++;
          await Campaign.findByIdAndUpdate(campaignId, {
            $inc: { errorCount: 1, bounceCount: 1 }
          });

          logger.error('Failed to send campaign email', {
            campaignId,
            contactId: contact._id,
            email: contact.email,
            error: error.message
          });
        }

        await sleep(delayPerEmailMs);
      }

      if (i + batchSize < contacts.length) {
        logger.info('Batch pause before next batch', { campaignId, batchDelayMs });
        await sleep(batchDelayMs);
      }
    }

    const finalCampaign = await Campaign.findById(campaignId);

    if (finalCampaign && finalCampaign.status !== 'paused') {
      finalCampaign.status = 'sent';
      finalCampaign.sentAt = new Date();
      await finalCampaign.save();
    }

    logger.info('Campaign batch send completed', {
      campaignId,
      failureCount
    });
  } catch (error) {
    await Campaign.findByIdAndUpdate(campaignId, { status: 'failed' });
    logger.error('Campaign batch send failed', { campaignId, error: error.message });
  } finally {
    activeCampaigns.delete(campaignKey);
  }
};

module.exports = {
  processCampaignInBatches,
  isCampaignActive,
  getBatchConfig
};
