"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import {
  addToWatchlist,
  getWatchlist,
  removeFromWatchlist,
  searchStocks,
  setWatchlistAlert,
  type WatchlistItem,
} from "@/lib/stock-api"
import { Bell, BellRing, Loader2, Plus, RefreshCw, Search, Trash2, TrendingDown, TrendingUp } from "lucide-react"
import { toast } from "sonner"
import { cn, formatDateTime } from "@/lib/utils"
import { useNotifications } from "@/lib/notifications-context"

interface WatchlistProps {
  // Opens the order form for this stock
  onTrade?: (symbol: string, side: "BUY" | "SELL") => void
}

const REFRESH_MS = 60 * 1000
const MAX_ITEMS = 25

const rupees = (value: number | null | undefined) =>
  value == null
    ? "—"
    : `₹${value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const shortSymbol = (symbol: string) => symbol.replace(/\.(NS|BO)$/, "")

function AlertStatus({ item }: { item: WatchlistItem }) {
  if (item.alertTriggeredAt) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge className="bg-green-600 hover:bg-green-600">Alert reached</Badge>
        <span className="text-muted-foreground">
          {rupees(item.alertTriggeredPrice)} on {formatDateTime(item.alertTriggeredAt)}
        </span>
      </div>
    )
  }
  if (item.targetPrice) {
    return (
      <div className="flex items-center gap-1.5 text-sm">
        <BellRing className="h-4 w-4 text-primary" aria-hidden="true" />
        <span>
          Alert when it {item.alertDirection === "below" ? "falls" : "rises"} to{" "}
          <span className="font-medium">{rupees(item.targetPrice)}</span>
        </span>
      </div>
    )
  }
  return <span className="text-sm text-muted-foreground">No alert set</span>
}

interface AddStockDialogProps {
  open: boolean
  existing: string[]
  onClose: () => void
  onAdded: () => void
}

function AddStockDialog({ open, existing, onClose, onAdded }: AddStockDialogProps) {
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<{ symbol: string; name: string }[]>([])
  const [searching, setSearching] = useState(false)
  const [adding, setAdding] = useState<string | null>(null)

  useEffect(() => {
    if (!open) {
      setQuery("")
      setResults([])
    }
  }, [open])

  // Search as the user types, after a short pause
  useEffect(() => {
    const term = query.trim()
    if (!term) {
      setResults([])
      return
    }
    let cancelled = false
    const timer = setTimeout(async () => {
      setSearching(true)
      try {
        const found = await searchStocks(term)
        if (!cancelled) setResults(found.slice(0, 6).map((s: any) => ({ symbol: s.symbol, name: s.name })))
      } catch {
        if (!cancelled) setResults([])
      } finally {
        if (!cancelled) setSearching(false)
      }
    }, 400)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query])

  const handleAdd = async (symbol: string) => {
    setAdding(symbol)
    try {
      await addToWatchlist(symbol)
      toast.success(`${shortSymbol(symbol)} added to your watchlist`)
      onAdded()
      onClose()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to add to watchlist")
    } finally {
      setAdding(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(isOpen: boolean) => !isOpen && onClose()}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>Add to watchlist</DialogTitle>
          <DialogDescription>Search for an NSE stock by name or symbol.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              autoFocus
              placeholder="e.g. TCS, Reliance, HDFCBANK"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="pl-9"
              aria-label="Search stocks"
            />
          </div>
          {searching && <p className="text-sm text-muted-foreground">Searching…</p>}
          {!searching && query.trim() && results.length === 0 && (
            <p className="text-sm text-muted-foreground">No stocks found. Try the NSE symbol, such as INFY.</p>
          )}
          <div className="max-h-72 space-y-2 overflow-y-auto">
            {results.map((stock) => {
              const already = existing.includes(stock.symbol)
              return (
                <div key={stock.symbol} className="flex items-center justify-between gap-3 rounded-md border p-2">
                  <div className="min-w-0">
                    <div className="font-medium">{shortSymbol(stock.symbol)}</div>
                    <div className="truncate text-sm text-muted-foreground">{stock.name}</div>
                  </div>
                  <Button size="sm" onClick={() => handleAdd(stock.symbol)} disabled={already || adding !== null}>
                    {adding === stock.symbol && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
                    {already ? "Added" : "Add"}
                  </Button>
                </div>
              )
            })}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

interface AlertDialogProps {
  item: WatchlistItem | null
  onClose: () => void
  onSaved: () => void
}

function PriceAlertDialog({ item, onClose, onSaved }: AlertDialogProps) {
  const [value, setValue] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!item) return
    setValue(item.targetPrice && !item.alertTriggeredAt ? String(item.targetPrice) : "")
    setError(null)
  }, [item])

  if (!item) return null

  const target = Number(value)
  const current = item.currentPrice
  const hint = !value
    ? null
    : !(target > 0)
      ? "Enter a price greater than zero."
      : current != null && target === current
        ? "That is the current price. Choose a price above or below it."
        : current != null
          ? `You'll get a notification when ${shortSymbol(item.symbol)} ${target > current ? "rises" : "falls"} to ${rupees(target)}.`
          : null

  const save = async (targetPrice: number | null) => {
    setError(null)
    setSaving(true)
    try {
      await setWatchlistAlert(item.symbol, targetPrice)
      toast.success(targetPrice == null ? "Alert removed" : "Alert saved")
      onSaved()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save the alert")
    } finally {
      setSaving(false)
    }
  }

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    if (!(target > 0)) return setError("Enter a price greater than zero.")
    save(target)
  }

  return (
    <Dialog open onOpenChange={(isOpen: boolean) => !isOpen && onClose()}>
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle>Price alert for {shortSymbol(item.symbol)}</DialogTitle>
          <DialogDescription>
            Current price {rupees(current)}. Alerts are checked every two minutes while the market is open, and each time you open your watchlist.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="alert-price">Alert price (₹)</Label>
            <Input
              id="alert-price"
              type="number"
              min="0"
              step="any"
              inputMode="decimal"
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
          </div>
          {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
          <DialogFooter className="gap-2 sm:gap-0">
            {item.targetPrice && !item.alertTriggeredAt ? (
              <Button type="button" variant="ghost" onClick={() => save(null)} disabled={saving} className="sm:mr-auto">
                Remove alert
              </Button>
            ) : null}
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button type="submit" disabled={saving || !value}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save alert
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function Watchlist({ onTrade }: WatchlistProps) {
  const [items, setItems] = useState<WatchlistItem[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [alertItem, setAlertItem] = useState<WatchlistItem | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const firedAlready = useRef<Set<string> | null>(null)
  const { refresh: refreshNotifications } = useNotifications()

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true)
    try {
      const list = await getWatchlist()
      setItems(list)
      setError(null)

      // Point out alerts that fired since the last refresh while the page was open
      const fired = new Set(list.filter((i) => i.alertTriggeredAt).map((i) => `${i.symbol}:${i.alertTriggeredAt}`))
      if (firedAlready.current) {
        let newlyFired = false
        for (const i of list) {
          if (i.alertTriggeredAt && !firedAlready.current.has(`${i.symbol}:${i.alertTriggeredAt}`)) {
            toast.success(`${shortSymbol(i.symbol)} reached your alert price: ${rupees(i.alertTriggeredPrice)}`)
            newlyFired = true
          }
        }
        // The alert also created a notification: show it on the bell now
        if (newlyFired) refreshNotifications()
      }
      firedAlready.current = fired
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load your watchlist")
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [refreshNotifications])

  useEffect(() => {
    load()
    const timer = setInterval(() => load(), REFRESH_MS)
    return () => clearInterval(timer)
  }, [load])

  const handleRemove = async (symbol: string) => {
    setRemoving(symbol)
    try {
      await removeFromWatchlist(symbol)
      setItems((prev) => prev.filter((i) => i.symbol !== symbol))
      toast.success(`${shortSymbol(symbol)} removed from your watchlist`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to remove from watchlist")
    } finally {
      setRemoving(null)
    }
  }

  const marketClosed = items.some((i) => i.marketState === "CLOSED")
  const full = items.length >= MAX_ITEMS

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1.5">
            <CardTitle className="flex items-center gap-2">
              Watchlist
              {items.length > 0 && <Badge variant="secondary">{items.length}/{MAX_ITEMS}</Badge>}
            </CardTitle>
            <CardDescription>
              Follow stocks and get a notification when one reaches your alert price.
              {marketClosed && " The market is closed, so prices are from the last trade."}
            </CardDescription>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button variant="outline" size="sm" onClick={() => load(true)} disabled={refreshing || loading}>
              <RefreshCw className={cn("mr-1 h-4 w-4", refreshing && "animate-spin")} />
              Refresh
            </Button>
            <Button size="sm" onClick={() => setAddOpen(true)} disabled={full}>
              <Plus className="mr-1 h-4 w-4" />
              Add stock
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {error && (
          <p className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300" role="alert">
            {error}
          </p>
        )}

        {loading ? (
          <div className="flex h-32 items-center justify-center">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <Bell className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
            <div>
              <p className="font-medium">Your watchlist is empty</p>
              <p className="text-sm text-muted-foreground">Add stocks to follow their prices and set alerts.</p>
            </div>
            <Button onClick={() => setAddOpen(true)}>
              <Plus className="mr-2 h-4 w-4" />
              Add your first stock
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            {items.map((item) => {
              const up = (item.change ?? 0) >= 0
              return (
                <div
                  key={item.symbol}
                  className="flex flex-col gap-3 rounded-lg border p-3 md:flex-row md:items-center"
                  data-testid={`watch-${item.symbol}`}
                >
                  <div className="min-w-0 md:w-56">
                    <div className="font-semibold">{shortSymbol(item.symbol)}</div>
                    <div className="truncate text-sm text-muted-foreground">{item.name}</div>
                  </div>

                  <div className="md:w-40">
                    <div className="font-semibold">{rupees(item.currentPrice)}</div>
                    {item.change != null && (
                      <div className={cn("flex items-center gap-1 text-sm", up ? "text-green-600" : "text-red-600")}>
                        {up ? <TrendingUp className="h-3.5 w-3.5" /> : <TrendingDown className="h-3.5 w-3.5" />}
                        {up ? "+" : ""}{item.change.toFixed(2)} ({item.changePercent?.toFixed(2)}%)
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <AlertStatus item={item} />
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" onClick={() => setAlertItem(item)}>
                      <BellRing className="mr-1 h-4 w-4" />
                      {item.targetPrice && !item.alertTriggeredAt ? "Edit alert" : item.alertTriggeredAt ? "New alert" : "Set alert"}
                    </Button>
                    {onTrade && (
                      <>
                        <Button size="sm" onClick={() => onTrade(item.symbol, "BUY")}>Buy</Button>
                        <Button size="sm" variant="outline" onClick={() => onTrade(item.symbol, "SELL")}>Sell</Button>
                      </>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-9 w-9 text-red-600 hover:text-red-700"
                      onClick={() => handleRemove(item.symbol)}
                      disabled={removing === item.symbol}
                      aria-label={`Remove ${shortSymbol(item.symbol)} from watchlist`}
                      title="Remove"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </CardContent>

      <AddStockDialog
        open={addOpen}
        existing={items.map((i) => i.symbol)}
        onClose={() => setAddOpen(false)}
        onAdded={() => load()}
      />
      <PriceAlertDialog item={alertItem} onClose={() => setAlertItem(null)} onSaved={() => load()} />
    </Card>
  )
}
