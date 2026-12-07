// backend/controllers/chatbotController.js

const geminiAPI = require('../utils/gemini');
const logger = require('../utils/logger');
const Transaction = require('../models/Transaction');
const Budget = require('../models/Budget');
const FinancialGoal = require('../models/FinancialGoal');
const ChatHistory = require('../models/ChatHistory');
const RecurringTransaction = require('../models/RecurringTransaction');
const mongoose = require('mongoose');
const { buildChatContext } = require('../services/chatContext');

// Dynamically require gemini module to avoid duplicate declaration issues
let geminiModule;
try {
  geminiModule = require('../utils/gemini');
} catch (error) {
  logger.error('Failed to load gemini module:', error);
  // Create a mock gemini module for error handling
  geminiModule = {
    sendMessage: async () => { throw new Error('Gemini module not available'); },
    generateFinancialInsights: async () => { throw new Error('Gemini module not available'); },
    getBudgetAdvice: async () => { throw new Error('Gemini module not available'); },
    getInvestmentAdvice: async () => { throw new Error('Gemini module not available'); },
    analyzeStockSentiment: async () => { throw new Error('Gemini module not available'); },
    categorizeTransaction: async () => { throw new Error('Gemini module not available'); },
    predictStockPrice: async () => { throw new Error('Gemini module not available'); }
  };
}

// The user's financial summary for the assistant. A chat still works without
// it, so a failure here is logged and the message is sent without context.
async function financialContextFor(userId) {
  try {
    return await buildChatContext(userId);
  } catch (error) {
    logger.error(`Could not build chat context: ${error.message}`);
    return null;
  }
}

// A short title for a new chat, from its first question and answer
async function generateChatTitle(message, response) {
  try {
    const prompt = `Based on the following conversation, generate a concise title (4-5 words) that summarizes the main topic. The title should be related to finance, budgeting, investing, or financial planning. Only return the title, nothing else.\n\nConversation:\nuser: ${message}\nassistant: ${response.slice(0, 2000)}`;
    const title = (await geminiModule.sendMessage(prompt, [])).trim().replace(/["'`*#]/g, '');
    return title.split(/\s+/).slice(0, 5).join(' ');
  } catch (titleError) {
    logger.error('Error generating title:', titleError);
    return message.split(' ').slice(0, 4).join(' ');
  }
}

// Status code and wording for an AI failure
function describeAiFailure(error) {
  const text = error?.message || '';
  if (text.includes('Rate limit') || text.includes('429')) {
    return { status: 429, message: 'Too many requests. Please try again in a moment.' };
  }
  if (text.includes('503') || text.includes('Service unavailable')) {
    return { status: 503, message: 'AI service temporarily unavailable. Please try again.' };
  }
  if (text.includes('API key')) {
    return { status: 500, message: 'AI service configuration error. Please contact support.' };
  }
  if (text.includes('could not answer')) {
    return { status: 422, message: text };
  }
  return { status: 500, message: 'Failed to get AI response. Please try again.' };
}

// @desc    Send message to chatbot
// @route   POST /api/v1/chatbot/query
// @access  Private
const sendMessage = async (req, res) => {
  try {
    const { message, conversationHistory = [], options = {} } = req.body;

    if (!message || message.trim().length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Message is required',
      });
    }

    // The assistant gets the user's financial summary with every message
    const context = await financialContextFor(req.user._id);
    const response = await geminiModule.sendMessage(message, conversationHistory, { context });

    // Generate title only on first user message if requested
    const title = options.generateTitle && conversationHistory.length <= 2
      ? await generateChatTitle(message, response)
      : null;

    logger.logBusiness('chatbot_query', {
      userId: req.user._id,
      messageLength: message.length,
      responseLength: response.length,
      titleGenerated: !!title,
    });

    res.json({
      success: true,
      data: {
        response,
        title,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    logger.logError(error, req);
    const failure = describeAiFailure(error);
    res.status(failure.status).json({ success: false, message: failure.message });
  }
};

// @desc    Send message to chatbot and stream the answer as it is written
// @route   POST /api/v1/chatbot/query/stream
// @access  Private
//
// Answers with server-sent events:
//   event: chunk  data: { text }                         a piece of the answer
//   event: done   data: { response, title, timestamp }   the whole answer
//   event: error  data: { status, message }              it failed
const streamMessage = async (req, res) => {
  const { message, conversationHistory = [], options = {} } = req.body;

  if (!message || message.trim().length === 0) {
    return res.status(400).json({ success: false, message: 'Message is required' });
  }

  // Stop asking the model if the user closes the page or presses stop
  const upstream = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) upstream.abort();
  });

  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    // no-transform stops proxies and compression from holding the answer back
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();

  const send = (event, data) => {
    if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  // Proxies close connections that stay silent for too long, so keep this one
  // alive while the model is still thinking
  const keepAlive = setInterval(() => {
    if (!res.writableEnded) res.write(': keep-alive\n\n');
  }, 10000);

  try {
    const context = await financialContextFor(req.user._id);
    const response = await geminiModule.streamMessage(message, conversationHistory, {
      context,
      signal: upstream.signal,
      onText: text => send('chunk', { text }),
    });

    const title = options.generateTitle && conversationHistory.length <= 2
      ? await generateChatTitle(message, response)
      : null;

    logger.logBusiness('chatbot_query', {
      userId: req.user._id,
      messageLength: message.length,
      responseLength: response.length,
      titleGenerated: !!title,
      streamed: true,
    });

    send('done', { response, title, timestamp: new Date().toISOString() });
  } catch (error) {
    if (!upstream.signal.aborted) {
      logger.logError(error, req);
      send('error', describeAiFailure(error));
    }
  } finally {
    clearInterval(keepAlive);
    if (!res.writableEnded) res.end();
  }
};

// @desc    Get financial insights
// @route   POST /api/v1/chatbot/insights
// @access  Private
const getFinancialInsights = async (req, res) => {
  try {
    const userContext = await getUserFinancialContext(req.user._id);
    
    const insights = await geminiModule.generateFinancialInsights(
      userContext.transactions,
      userContext.budgets,
      userContext.goals
    );

    logger.logBusiness('financial_insights', {
      userId: req.user._id,
    });

    res.json({
      success: true,
      data: {
        insights,
        context: userContext,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    logger.logError(error, req);
    res.status(500).json({
      success: false,
      message: 'Failed to generate financial insights',
    });
  }
};

// @desc    Get budget advice
// @route   POST /api/v1/chatbot/budget-advice
// @access  Private
const getBudgetAdvice = async (req, res) => {
  try {
    const { income, expenses, goals } = req.body;

    if (!income || !expenses) {
      return res.status(400).json({
        success: false,
        message: 'Income and expenses are required',
      });
    }

    const advice = await geminiModule.getBudgetAdvice(income, expenses, goals || []);

    logger.logBusiness('budget_advice', {
      userId: req.user._id,
      income,
      expenses,
    });

    res.json({
      success: true,
      data: {
        advice,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    logger.logError(error, req);
    res.status(500).json({
      success: false,
      message: 'Failed to get budget advice',
    });
  }
};

// @desc    Get investment advice
// @route   POST /api/v1/chatbot/investment-advice
// @access  Private
const getInvestmentAdvice = async (req, res) => {
  try {
    const { riskProfile, investmentAmount, timeHorizon } = req.body;

    if (!riskProfile || !investmentAmount || !timeHorizon) {
      return res.status(400).json({
        success: false,
        message: 'Risk profile, investment amount, and time horizon are required',
      });
    }

    const advice = await geminiModule.getInvestmentAdvice(
      riskProfile,
      investmentAmount,
      timeHorizon
    );

    logger.logBusiness('investment_advice', {
      userId: req.user._id,
      riskProfile,
      investmentAmount,
      timeHorizon,
    });

    res.json({
      success: true,
      data: {
        advice,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    logger.logError(error, req);
    res.status(500).json({
      success: false,
      message: 'Failed to get investment advice',
    });
  }
};

// @desc    Analyze stock sentiment
// @route   POST /api/v1/chatbot/stock-sentiment
// @access  Private
const analyzeStockSentiment = async (req, res) => {
  try {
    const { stockSymbol, newsData } = req.body;

    if (!stockSymbol || !newsData || !Array.isArray(newsData)) {
      return res.status(400).json({
        success: false,
        message: 'Stock symbol and news data array are required',
      });
    }

    const sentiment = await geminiModule.analyzeStockSentiment(stockSymbol, newsData);

    logger.logBusiness('stock_sentiment_analysis', {
      userId: req.user._id,
      stockSymbol,
      newsCount: newsData.length,
    });

    res.json({
      success: true,
      data: {
        stockSymbol,
        sentiment,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    logger.logError(error, req);
    res.status(500).json({
      success: false,
      message: 'Failed to analyze stock sentiment',
    });
  }
};

// @desc    Categorize transaction
// @route   POST /api/v1/chatbot/categorize-transaction
// @access  Private
const categorizeTransaction = async (req, res) => {
  try {
    const { description, amount, type } = req.body;

    if (!description || !amount || !type) {
      return res.status(400).json({
        success: false,
        message: 'Description, amount, and type are required',
      });
    }

    const categorization = await geminiModule.categorizeTransaction(description, amount, type);

    logger.logBusiness('transaction_categorization', {
      userId: req.user._id,
      description: description.substring(0, 50),
      amount,
      type,
      category: categorization.category,
      confidence: categorization.confidence,
    });

    res.json({
      success: true,
      data: {
        categorization,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    logger.logError(error, req);
    res.status(500).json({
      success: false,
      message: 'Failed to categorize transaction',
    });
  }
};

// @desc    Predict stock price
// @route   POST /api/v1/chatbot/stock-prediction
// @access  Private
const predictStockPrice = async (req, res) => {
  try {
    const { stockSymbol, historicalData } = req.body;

    if (!stockSymbol || !historicalData || !Array.isArray(historicalData)) {
      return res.status(400).json({
        success: false,
        message: 'Stock symbol and historical data array are required',
      });
    }

    const prediction = await geminiModule.predictStockPrice(stockSymbol, historicalData);

    logger.logBusiness('stock_prediction', {
      userId: req.user._id,
      stockSymbol,
      dataPoints: historicalData.length,
    });

    res.json({
      success: true,
      data: {
        stockSymbol,
        prediction,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    logger.logError(error, req);
    res.status(500).json({
      success: false,
      message: 'Failed to predict stock price',
    });
  }
};

// @desc    Save chat history
// @route   POST /api/v1/chatbot/save-chat
// @access  Private
const saveChatHistory = async (req, res) => {
  try {
    const { title, messages, promptCount, chatId } = req.body;

    // If chatId is provided, check if it's a valid ObjectId or a timestamp
    if (chatId) {
      let chat;
      
      // Check if chatId is a valid ObjectId
      if (mongoose.Types.ObjectId.isValid(chatId)) {
        chat = await ChatHistory.findOne({ _id: chatId, user: req.user._id });
      } else {
        // If not a valid ObjectId, it's a timestamp, so we need to find by a custom field
        // We'll use a timestamp field to store the original timestamp
        chat = await ChatHistory.findOne({ user: req.user._id, timestamp: chatId });
      }
      
      if (chat) {
        // Update existing chat
        chat.title = title;
        chat.messages = messages;
        chat.promptCount = promptCount;
        await chat.save();

        logger.logBusiness('chat_history_updated', {
          userId: req.user._id,
          chatId: chat._id,
          messageCount: messages.length,
        });

        return res.json({
          success: true,
          data: chat,
        });
      }
    }

    // Create new chat history
    const chatHistory = await ChatHistory.create({
      user: req.user._id,
      title,
      messages,
      promptCount,
      timestamp: chatId || Date.now().toString() // Store the original timestamp
    });

    logger.logBusiness('chat_history_created', {
      userId: req.user._id,
      chatId: chatHistory._id,
      messageCount: messages.length,
    });

    res.status(201).json({
      success: true,
      data: chatHistory,
    });
  } catch (error) {
    logger.logError(error, req);
    res.status(500).json({
      success: false,
      message: 'Failed to save chat history',
    });
  }
};

// @desc    Get user's chat history
// @route   GET /api/v1/chatbot/chat-history
// @access  Private
const getChatHistory = async (req, res) => {
  try {
    const chatHistory = await ChatHistory.find({ user: req.user._id })
      .sort({ createdAt: -1 })
      .limit(5);

    logger.logBusiness('chat_history_retrieved', {
      userId: req.user._id,
      chatCount: chatHistory.length,
    });

    res.json({
      success: true,
      data: chatHistory,
    });
  } catch (error) {
    logger.logError(error, req);
    res.status(500).json({
      success: false,
      message: 'Failed to get chat history',
    });
  }
};

// @desc    Delete chat history
// @route   DELETE /api/v1/chatbot/chat-history/:id
// @access  Private
const deleteChatHistory = async (req, res) => {
  try {
    const { id } = req.params;
    let chat;
    
    // Check if id is a valid ObjectId
    if (mongoose.Types.ObjectId.isValid(id)) {
      chat = await ChatHistory.findOne({ _id: id, user: req.user._id });
    } else {
      // If not a valid ObjectId, find by timestamp
      chat = await ChatHistory.findOne({ user: req.user._id, timestamp: id });
    }
    
    if (!chat) {
      return res.status(404).json({
        success: false,
        message: 'Chat not found',
      });
    }

    await chat.deleteOne();

    logger.logBusiness('chat_history_deleted', {
      userId: req.user._id,
      chatId: chat._id,
    });

    res.json({
      success: true,
      message: 'Chat deleted successfully',
    });
  } catch (error) {
    logger.logError(error, req);
    res.status(500).json({
      success: false,
      message: 'Failed to delete chat history',
    });
  }
};

// @desc    Clear all chat history for user
// @route   DELETE /api/v1/chatbot/chat-history
// @access  Private
const clearChatHistory = async (req, res) => {
  try {
    const result = await ChatHistory.deleteMany({ user: req.user._id });

    logger.logBusiness('chat_history_cleared', {
      userId: req.user._id,
      deletedCount: result.deletedCount,
    });

    res.json({
      success: true,
      message: 'All chat history cleared',
    });
  } catch (error) {
    logger.logError(error, req);
    res.status(500).json({
      success: false,
      message: 'Failed to clear chat history',
    });
  }
};

// Helper function to get user's financial context
const getUserFinancialContext = async (userId) => {
  try {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    
    // Get dates for past 3 months
    const threeMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 3, 1);
    const twoMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 2, 1);
    const oneMonthAgo = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    
    const endOfThreeMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 2, 0);
    const endOfTwoMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 1, 0);
    const endOfOneMonthAgo = new Date(now.getFullYear(), now.getMonth(), 0);

    // Get all transactions
    const allTransactions = await Transaction.find({ user: userId });
    
    // Get current month transactions
    const currentMonthTransactions = await Transaction.find({
      user: userId,
      date: { $gte: startOfMonth, $lte: endOfMonth },
    }).sort({ date: -1 });
    
    // Get past months transactions
    const threeMonthsAgoTransactions = await Transaction.find({
      user: userId,
      date: { $gte: threeMonthsAgo, $lte: endOfThreeMonthsAgo },
    });
    
    const twoMonthsAgoTransactions = await Transaction.find({
      user: userId,
      date: { $gte: twoMonthsAgo, $lte: endOfTwoMonthsAgo },
    });
    
    const oneMonthAgoTransactions = await Transaction.find({
      user: userId,
      date: { $gte: oneMonthAgo, $lte: endOfOneMonthAgo },
    });

    // Calculate income and expenses
    const calculateFinancials = (transactions) => {
      const income = transactions
        .filter(t => t.type === 'income')
        .reduce((sum, t) => sum + t.amount, 0);
      
      const expenses = transactions
        .filter(t => t.type === 'expense')
        .reduce((sum, t) => sum + t.amount, 0);
      
      return { income, expenses };
    };

    const allFinancials = calculateFinancials(allTransactions);
    const currentMonthFinancials = calculateFinancials(currentMonthTransactions);
    const threeMonthsAgoFinancials = calculateFinancials(threeMonthsAgoTransactions);
    const twoMonthsAgoFinancials = calculateFinancials(twoMonthsAgoTransactions);
    const oneMonthAgoFinancials = calculateFinancials(oneMonthAgoTransactions);

    const topCategories = await Transaction.aggregate([
      {
        $match: {
          user: userId,
          date: { $gte: startOfMonth, $lte: endOfMonth },
          type: 'expense',
        },
      },
      {
        $group: {
          _id: '$category',
          total: { $sum: '$amount' },
        },
      },
      {
        $sort: { total: -1 },
      },
      {
        $limit: 5,
      },
    ]);

    // Get active budgets
    const budgets = await Budget.find({
      user: userId,
      status: 'active',
      startDate: { $lte: endOfMonth },
      endDate: { $gte: startOfMonth },
    });

    // Placeholder budgets with no amount set are left out: they cannot be
    // over budget and would make the average a division by zero.
    const fundedBudgets = budgets.filter(b => b.totalAmount > 0);
    const overBudgetCount = fundedBudgets.filter(b => b.spentAmount > b.totalAmount).length;
    const avgUtilization = fundedBudgets.length > 0 ?
      fundedBudgets.reduce((sum, b) => sum + (b.spentAmount / b.totalAmount * 100), 0) / fundedBudgets.length : 0;

    // Get active goals
    const goals = await FinancialGoal.find({
      user: userId,
      status: 'active',
    });

    const totalTarget = goals.reduce((sum, g) => sum + g.targetAmount, 0);
    const avgProgress = goals.length > 0 ?
      goals.reduce((sum, g) => sum + g.progressPercentage, 0) / goals.length : 0;

    // Get recurring transactions (subscriptions, bills, etc.)
    let recurringData = {
      count: 0,
      activeCount: 0,
      totalMonthlyExpenses: 0,
      totalMonthlyIncome: 0,
      expenses: [],
      income: [],
    };

    try {
      const recurringTransactions = await RecurringTransaction.find({
        user: userId,
        isActive: true,
      });

      const recurringExpenses = recurringTransactions.filter(r => r.type === 'expense');
      const recurringIncome = recurringTransactions.filter(r => r.type === 'income');

      // Calculate monthly equivalent amounts
      const getMonthlyAmount = (amount, frequency) => {
        switch (frequency) {
          case 'daily': return amount * 30;
          case 'weekly': return amount * 4;
          case 'monthly': return amount;
          case 'yearly': return amount / 12;
          default: return amount;
        }
      };

      const totalMonthlyExpenses = recurringExpenses.reduce(
        (sum, r) => sum + getMonthlyAmount(r.amount, r.frequency), 0
      );

      const totalMonthlyIncome = recurringIncome.reduce(
        (sum, r) => sum + getMonthlyAmount(r.amount, r.frequency), 0
      );

      recurringData = {
        count: recurringTransactions.length,
        activeCount: recurringTransactions.length,
        totalMonthlyExpenses: Math.round(totalMonthlyExpenses),
        totalMonthlyIncome: Math.round(totalMonthlyIncome),
        expenses: recurringExpenses.map(r => ({
          description: r.description,
          amount: r.amount,
          frequency: r.frequency,
          category: r.category,
          monthlyEquivalent: Math.round(getMonthlyAmount(r.amount, r.frequency)),
        })),
        income: recurringIncome.map(r => ({
          description: r.description,
          amount: r.amount,
          frequency: r.frequency,
          category: r.category,
          monthlyEquivalent: Math.round(getMonthlyAmount(r.amount, r.frequency)),
        })),
      };
    } catch (error) {
      logger.error('Error fetching recurring transactions:', error);
    }

    return {
      transactions: {
        count: currentMonthTransactions.length,
        totalIncome: currentMonthFinancials.income,
        totalExpenses: currentMonthFinancials.expenses,
        topCategories: topCategories.map(c => c._id),
      },
      budgets: {
        count: budgets.length,
        activeCount: budgets.length,
        overBudgetCount,
        avgUtilization: Math.round(avgUtilization),
      },
      goals: {
        count: goals.length,
        activeCount: goals.length,
        totalTarget,
        avgProgress: Math.round(avgProgress),
      },
      recurring: recurringData,
      historicalData: {
        allTime: {
          income: allFinancials.income,
          expenses: allFinancials.expenses,
        },
        threeMonthsAgo: {
          income: threeMonthsAgoFinancials.income,
          expenses: threeMonthsAgoFinancials.expenses,
        },
        twoMonthsAgo: {
          income: twoMonthsAgoFinancials.income,
          expenses: twoMonthsAgoFinancials.expenses,
        },
        oneMonthAgo: {
          income: oneMonthAgoFinancials.income,
          expenses: oneMonthAgoFinancials.expenses,
        },
        currentMonth: {
          income: currentMonthFinancials.income,
          expenses: currentMonthFinancials.expenses,
        },
      },
    };
  } catch (error) {
    logger.error('Error getting user financial context:', error);
    return {
      transactions: { count: 0, totalIncome: 0, totalExpenses: 0, topCategories: [] },
      budgets: { count: 0, activeCount: 0, overBudgetCount: 0, avgUtilization: 0 },
      goals: { count: 0, activeCount: 0, totalTarget: 0, avgProgress: 0 },
      recurring: {
        count: 0,
        activeCount: 0,
        totalMonthlyExpenses: 0,
        totalMonthlyIncome: 0,
        expenses: [],
        income: [],
      },
      historicalData: {
        allTime: { income: 0, expenses: 0 },
        threeMonthsAgo: { income: 0, expenses: 0 },
        twoMonthsAgo: { income: 0, expenses: 0 },
        oneMonthAgo: { income: 0, expenses: 0 },
        currentMonth: { income: 0, expenses: 0 },
      },
    };
  }
};

module.exports = {
  sendMessage,
  streamMessage,
  getFinancialInsights,
  getBudgetAdvice,
  getInvestmentAdvice,
  analyzeStockSentiment,
  categorizeTransaction,
  predictStockPrice,
  saveChatHistory,
  getChatHistory,
  deleteChatHistory,
  clearChatHistory,
};