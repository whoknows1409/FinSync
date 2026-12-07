const watchlistService = require('../services/watchlistService');
const logger = require('../utils/logger');

const symbolParam = req => String(req.params.symbol || '').trim().toUpperCase();

function sendError(res, error, fallbackMessage) {
  if (error instanceof watchlistService.WatchlistError) {
    return res.status(error.status).json({ success: false, message: error.message });
  }
  logger.error(`${fallbackMessage}: ${error.message}`);
  res.status(500).json({ success: false, message: fallbackMessage });
}

// @desc    Watchlist with live prices; alerts reached at these prices fire now
// @route   GET /api/v1/trading/watchlist
// @access  Private
exports.getWatchlist = async (req, res) => {
  try {
    const watchlist = await watchlistService.listWatchlist(req.user._id);
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, data: { watchlist, limit: watchlistService.MAX_ITEMS } });
  } catch (error) {
    sendError(res, error, 'Failed to load watchlist');
  }
};

// @desc    Add a stock, optionally with an alert price
// @route   POST /api/v1/trading/watchlist
// @access  Private
exports.addToWatchlist = async (req, res) => {
  try {
    const { symbol, targetPrice, notes } = req.body;
    const item = await watchlistService.addToWatchlist(req.user._id, {
      symbol: String(symbol).trim().toUpperCase(),
      targetPrice: targetPrice ?? null,
      notes,
    });
    res.status(201).json({ success: true, data: { item } });
  } catch (error) {
    sendError(res, error, 'Failed to add to watchlist');
  }
};

// @desc    Set, change or clear (targetPrice: null) the alert, or change notes
// @route   PUT /api/v1/trading/watchlist/:symbol
// @access  Private
exports.updateWatchlistItem = async (req, res) => {
  try {
    const { targetPrice, notes } = req.body;
    await watchlistService.updateWatchlistItem(req.user._id, symbolParam(req), { targetPrice, notes });
    res.json({ success: true });
  } catch (error) {
    sendError(res, error, 'Failed to update watchlist');
  }
};

// @desc    Remove a stock
// @route   DELETE /api/v1/trading/watchlist/:symbol
// @access  Private
exports.removeFromWatchlist = async (req, res) => {
  try {
    await watchlistService.removeFromWatchlist(req.user._id, symbolParam(req));
    res.json({ success: true });
  } catch (error) {
    sendError(res, error, 'Failed to remove from watchlist');
  }
};
