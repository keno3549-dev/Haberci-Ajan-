const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const TelegramBot = require('node-telegram-bot-api');
const cron = require('node-cron');
require('dotenv').config();

// ============================================
// 🎯 CONFIGURATION
// ============================================

const config = {
  telegramToken: process.env.TELEGRAM_TOKEN || '7897648835:AAHQLDVr5PvCW1zpH5qIkN0Ue3xYXpHVAqE',
  chatId: process.env.CHAT_ID || '-1002394868343',
  anthropicApiKey: process.env.ANTHROPIC_API_KEY,
  investingBaseUrl: 'https://tr.investing.com/news/pro',
  scheduleTimes: ['09:00', '12:00', '15:00', '18:00', '21:00'],
  maxArticlesPerCycle: 5,
  confidenceThreshold: 0.6,
  requestDelayMs: 3000,
  proxyRotation: false,
  port: process.env.PORT || 3000,
  nodeEnv: process.env.NODE_ENV || 'development'
};

const app = express();
const bot = new TelegramBot(config.telegramToken, { polling: false });

// ============================================
// 📋 FILTERS & BLACKLIST
// ============================================

const FILTERS = {
  blacklistKeywords: [
    'Bitcoin', 'Ethereum', 'Crypto', 'Blockchain', 'NFT', 'DeFi',
    'Dogecoin', 'XRP', 'Litecoin', 'Altcoin'
  ],
  whitelistCategories: [
    'Borsa', 'Stock', 'Equity', 'Emtia', 'Commodity',
    'Döviz', 'Forex', 'Tahvil', 'Bond', 'Endeks', 'Index'
  ],
  highImpactKeywords: [
    'M&A', 'Satın Al', 'Merger', 'Acquisition', 'Analyst Rating', 'Upgrade',
    'Earnings Beat', 'EPS', 'Temettü', 'Dividend', 'TCMB', 'Federal Reserve'
  ],
  turkishCompanies: [
    'GARAN', 'ISCTR', 'AKBNK', 'THYAO', 'TUPRS', 'KCHOL',
    'ASELS', 'TOASO', 'EREGL', 'SASA', 'YKBNK'
  ]
};

// ============================================
// 🧹 HELPER FUNCTIONS
// ============================================

function shouldIncludeArticle(title, content = '') {
  const text = (title + ' ' + content).toLowerCase();
  
  for (let keyword of FILTERS.blacklistKeywords) {
    if (text.includes(keyword.toLowerCase())) {
      console.log(`   ⛔ Filtered: Contains blacklist keyword "${keyword}"`);
      return false;
    }
  }
  
  let isHighImpact = false;
  for (let keyword of FILTERS.highImpactKeywords) {
    if (text.includes(keyword.toLowerCase())) {
      isHighImpact = true;
      break;
    }
  }
  
  if (isHighImpact) {
    console.log(`   🌟 HIGH IMPACT NEWS`);
    return true;
  }
  
  let hasTurkish = FILTERS.turkishCompanies.some(c => text.includes(c.toLowerCase()));
  let hasCategory = FILTERS.whitelistCategories.some(c => text.includes(c.toLowerCase()));
  
  if (!hasTurkish && !hasCategory) {
    console.log(`   ⛔ Filtered: Not Turkish/high-impact`);
    return false;
  }
  
  return true;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ============================================
// 📰 FETCH NEWS
// ============================================

async function fetchProNews() {
  console.log('\n📡 Fetching Pro News from Investing.com...');
  
  try {
    const response = await axios.get(config.investingBaseUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
      },
      timeout: 10000
    });
    
    const $ = cheerio.load(response.data);
    const articles = [];
    
    $('li').each((index, element) => {
      const link = $(element).find('a[href*="/news/pro/"]').first();
      const title = link.text().trim();
      const href = link.attr('href');
      
      if (title && href) {
        const url = href.startsWith('http') ? href : 'https://tr.investing.com' + href;
        articles.push({ title, url, timestamp: new Date().toISOString() });
      }
    });
    
    console.log(`✅ Found ${articles.length} total articles`);
    return articles;
    
  } catch (error) {
    console.error('❌ Error fetching news:', error.message);
    return [];
  }
}

// ============================================
// 📄 GET ARTICLE CONTENT
// ============================================

async function getArticleContent(url) {
  try {
    await sleep(config.requestDelayMs);
    
    const response = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
      },
      timeout: 8000
    });
    
    const $ = cheerio.load(response.data);
    const content = $('article, [class*="article-content"]')
      .text()
      .trim()
      .replace(/\s+/g, ' ')
      .substring(0, 1500);
    
    return content;
  } catch (error) {
    console.error(`   ⚠️ Error fetching content:`, error.message);
    return '';
  }
}

// ============================================
// 🧠 ANALYZE WITH CLAUDE
// ============================================

async function analyzeNewsWithClaude(title, content, companies) {
  if (!config.anthropicApiKey) {
    console.log('   ⚠️ Claude API key not configured');
    return {
      sentiment: 'HOLD',
      confidence: 0,
      analysis: 'API key missing',
      recommendation: 'Manual review required',
      impactedMarkets: companies,
      error: true
    };
  }
  
  try {
    const prompt = `Analyze this financial news BRIEFLY:
TITLE: ${title}
CONTENT: ${content}
AFFECTED: ${companies.join(', ')}

Respond ONLY with JSON (no markdown):
{
  "sentiment": "BULL|BEAR|HOLD",
  "confidence": 0-100,
  "analysis": "1-2 sentence in Turkish",
  "recommendation": "Short recommendation"
}`;

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.anthropicApiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-opus-4-6',
        max_tokens: 300,
        messages: [{ role: 'user', content: prompt }]
      })
    });
    
    const data = await response.json();
    
    if (!data.content || !data.content[0]) {
      throw new Error('Invalid API response');
    }
    
    const analysisText = data.content[0].text;
    const jsonMatch = analysisText.match(/\{[\s\S]*\}/);
    
    if (jsonMatch) {
      const analysis = JSON.parse(jsonMatch[0]);
      return {
        sentiment: analysis.sentiment || 'HOLD',
        confidence: Math.min(100, Math.max(0, analysis.confidence || 50)),
        analysis: analysis.analysis || '',
        recommendation: analysis.recommendation || '',
        impactedMarkets: companies
      };
    }
    
    return {
      sentiment: 'HOLD',
      confidence: 50,
      analysis: analysisText.substring(0, 200),
      recommendation: 'Review manually',
      impactedMarkets: companies
    };
    
  } catch (error) {
    console.error('   ❌ Claude API error:', error.message);
    return {
      sentiment: 'HOLD',
      confidence: 0,
      analysis: 'Analysis failed',
      recommendation: 'Manual review',
      impactedMarkets: companies,
      error: true
    };
  }
}

// ============================================
// 🏷️ EXTRACT COMPANIES
// ============================================

function extractCompanyNames(title, content) {
  const companies = new Set();
  const text = (title + ' ' + content).toUpperCase();
  
  const patterns = [
    /\b([A-Z]{1,5})\s+(Corp|Inc|Ltd|Holding|Group|Bank|A\.Ş|AS)\b/g,
    /\b(Tesla|TSLA|Apple|AAPL|Microsoft|MSFT|Amazon|AMZN|Google|Alphabet|GOOGL)\b/gi,
    /\b(Garanti|GARAN|İş|ISCTR|Akbank|AKBNK|THY|Tüpraş|TUPRS)\b/gi
  ];
  
  patterns.forEach(pattern => {
    let match;
    while ((match = pattern.exec(text)) !== null) {
      companies.add(match[0].trim());
    }
  });
  
  return Array.from(companies).slice(0, 5);
}

// ============================================
// 📱 FORMAT TELEGRAM MESSAGE
// ============================================

function formatTelegramMessage(title, analysis, companies) {
  if (analysis.error) return null;
  
  const sentimentEmoji = {
    'BULL': '🚀',
    'BEAR': '⚠️',
    'HOLD': '⏸️'
  }[analysis.sentiment] || '📊';
  
  const confidenceBar = '█'.repeat(Math.floor(analysis.confidence / 10)) + 
                        '░'.repeat(10 - Math.floor(analysis.confidence / 10));
  
  const message = `${sentimentEmoji} *${analysis.sentiment}*

📰 *${title}*

📊 ${analysis.analysis}

💡 *${analysis.recommendation}*

📈 ${companies.length > 0 ? companies.join(' • ') : 'N/A'}

🎯 Güven: \`${confidenceBar}\` ${analysis.confidence}%

⏰ ${new Date().toLocaleString('tr-TR')}`;

  return message;
}

// ============================================
// 💬 SEND TO TELEGRAM
// ============================================

async function sendToTelegram(message) {
  if (!message) return;
  
  try {
    await bot.sendMessage(config.chatId, message, { parse_mode: 'Markdown' });
    console.log('   ✅ Telegram sent');
  } catch (error) {
    console.error('   ❌ Telegram error:', error.message);
  }
}

// ============================================
// 🎯 MAIN AGENT CYCLE
// ============================================

async function runAgentCycle() {
  console.log('\n' + '='.repeat(60));
  console.log(`🤖 AGENT CYCLE - ${new Date().toLocaleString('tr-TR')}`);
  console.log('='.repeat(60));
  
  try {
    const allArticles = await fetchProNews();
    if (allArticles.length === 0) {
      console.log('⚠️ No articles found');
      return;
    }
    
    console.log(`\n🔍 Filtering ${allArticles.length} articles...`);
    const filteredArticles = [];
    
    for (const article of allArticles) {
      if (shouldIncludeArticle(article.title)) {
        filteredArticles.push(article);
        if (filteredArticles.length >= config.maxArticlesPerCycle) break;
      }
    }
    
    console.log(`✅ Filtered to ${filteredArticles.length} articles`);
    
    if (filteredArticles.length === 0) {
      console.log('⚠️ No articles passed filters');
      return;
    }
    
    console.log(`\n📝 Analyzing ${filteredArticles.length} articles...\n`);
    let sentCount = 0;
    
    for (const article of filteredArticles) {
      console.log(`\n📰 "${article.title.substring(0, 60)}..."`);
      
      const content = await getArticleContent(article.url);
      if (!content) {
        console.log('   ⚠️ Could not fetch content');
        continue;
      }
      
      const companies = extractCompanyNames(article.title, content);
      console.log(`   Companies: ${companies.join(', ')}`);
      
      const analysis = await analyzeNewsWithClaude(
        article.title,
        content,
        companies
      );
      
      console.log(`   Sentiment: ${analysis.sentiment} (${analysis.confidence}%)`);
      
      if (analysis.confidence < config.confidenceThreshold) {
        console.log(`   ⚠️ Confidence below threshold`);
        continue;
      }
      
      const message = formatTelegramMessage(article.title, analysis, companies);
      if (message) {
        await sendToTelegram(message);
        sentCount++;
      }
      
      await sleep(2000);
    }
    
    console.log(`\n${'='.repeat(60)}`);
    console.log(`✅ Cycle complete: ${sentCount} messages sent`);
    console.log('='.repeat(60));
    
  } catch (error) {
    console.error('❌ Agent error:', error);
  }
}

// ============================================
// ⏰ SCHEDULE
// ============================================

console.log('\n⏰ Scheduling agent cycles...');
config.scheduleTimes.forEach(time => {
  const [hour, minute] = time.split(':');
  cron.schedule(`${minute} ${hour} * * *`, () => {
    console.log(`\n🔔 Scheduled cycle triggered at ${time}`);
    runAgentCycle().catch(console.error);
  });
  console.log(`   ✅ Scheduled for ${time}`);
});

// ============================================
// 🌐 EXPRESS API
// ============================================

app.use(express.json());

app.post('/run-agent', async (req, res) => {
  res.json({ status: 'Agent cycle started', timestamp: new Date() });
  runAgentCycle().catch(console.error);
});

app.get('/health', (req, res) => {
  res.json({
    status: 'alive',
    timestamp: new Date(),
    nextSchedules: config.scheduleTimes
  });
});

app.get('/config', (req, res) => {
  res.json({
    scheduleTimes: config.scheduleTimes,
    maxArticlesPerCycle: config.maxArticlesPerCycle,
    confidenceThreshold: config.confidenceThreshold,
    telegramConfigured: !!config.telegramToken,
    claudeConfigured: !!config.anthropicApiKey
  });
});

// ============================================
// 🚀 START SERVER
// ============================================

const PORT = config.port;
app.listen(PORT, () => {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`🚀 Investing.com Pro News Agent Server`);
  console.log(`${'='.repeat(60)}`);
  console.log(`📍 Port: ${PORT}`);
  console.log(`📅 Schedule: ${config.scheduleTimes.join(', ')}`);
  console.log(`\n📝 API Endpoints:`);
  console.log(`   POST http://localhost:${PORT}/run-agent`);
  console.log(`   GET http://localhost:${PORT}/health`);
  console.log(`   GET http://localhost:${PORT}/config`);
  console.log(`${'='.repeat(60)}\n`);
});

setTimeout(() => {
  console.log('🔄 Running initial cycle...');
  runAgentCycle().catch(console.error);
}, 3000);
