"use client"

import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useTransactions, type Transaction } from "@/lib/transactions-context"
import { transactionAPI } from "@/lib/api-service"
import { ChevronLeft, ChevronRight, Edit, History, Loader2, Search, Trash2 } from "lucide-react"
import { TransactionForm } from "./transaction-form"

const PAGE_SIZE = 25

const CATEGORIES = [
  "Food & Dining",
  "Transportation",
  "Shopping",
  "Entertainment",
  "Bills & Utilities",
  "Utilities",
  "Healthcare",
  "Education",
  "Travel",
  "Housing",
  "Investments",
  "Investment",
  "Savings",
  "Salary",
  "Freelance",
  "Business",
  "Other Income",
  "Other Expense",
]

interface Pagination {
  page: number
  limit: number
  total: number
  pages: number
}

const rupees = (value: number) => `₹${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`

// The full history, a page at a time from the server, with search and filters
export function TransactionsTable() {
  // The shared list is only watched here: when a transaction is added, edited
  // or deleted anywhere, the page being shown is reloaded
  const { transactions, deleteTransaction } = useTransactions()
  const [editingTransaction, setEditingTransaction] = useState<Transaction | null>(null)

  const [page, setPage] = useState(1)
  const [searchInput, setSearchInput] = useState("")
  const [search, setSearch] = useState("")
  const [type, setType] = useState("all")
  const [category, setCategory] = useState("all")

  const [rows, setRows] = useState<Transaction[]>([])
  const [pagination, setPagination] = useState<Pagination | null>(null)
  const [totals, setTotals] = useState({ income: 0, expense: 0 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Search after a short pause in typing
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim())
      setPage(1)
    }, 350)
    return () => clearTimeout(timer)
  }, [searchInput])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    transactionAPI
      .getTransactionsPage({ page, limit: PAGE_SIZE, search, type, category })
      .then((response: any) => {
        if (cancelled) return
        // Deleting the last row of the last page: step back a page
        if (response.data.length === 0 && page > 1 && response.pagination.total > 0) {
          setPage(response.pagination.pages)
          return
        }
        setRows(response.data)
        setPagination(response.pagination)
        setTotals(response.totals || { income: 0, expense: 0 })
        setError(null)
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message || "Failed to load transactions")
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [page, search, type, category, transactions])

  const handleDelete = (id: string) => {
    if (confirm("Are you sure you want to delete this transaction?")) {
      deleteTransaction(id)
    }
  }

  if (editingTransaction) {
    return <TransactionForm editingTransaction={editingTransaction} onCancel={() => setEditingTransaction(null)} />
  }

  const filtered = Boolean(search) || type !== "all" || category !== "all"
  const first = pagination && pagination.total > 0 ? (pagination.page - 1) * pagination.limit + 1 : 0
  const last = pagination ? Math.min(pagination.page * pagination.limit, pagination.total) : 0

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg sm:text-xl">
          <History className="h-4 w-4 sm:h-5 sm:w-5" />
          Transaction History
        </CardTitle>
        <CardDescription className="text-sm">View and manage all your transactions</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto_auto]">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              placeholder="Search descriptions"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              className="pl-9"
              aria-label="Search transactions"
            />
          </div>
          <Select value={type} onValueChange={(value: string) => { setType(value); setPage(1) }}>
            <SelectTrigger className="sm:w-36" aria-label="Filter by type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All types</SelectItem>
              <SelectItem value="income">Income</SelectItem>
              <SelectItem value="expense">Expenses</SelectItem>
            </SelectContent>
          </Select>
          <Select value={category} onValueChange={(value: string) => { setCategory(value); setPage(1) }}>
            <SelectTrigger className="sm:w-48" aria-label="Filter by category">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All categories</SelectItem>
              {CATEGORIES.map((c) => (
                <SelectItem key={c} value={c}>{c}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {pagination && pagination.total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground" data-testid="history-summary">
            <span>
              Showing {first}–{last} of {pagination.total}
              {filtered ? " matching" : ""} transaction{pagination.total === 1 ? "" : "s"}
            </span>
            <span>
              Income <span className="font-medium text-green-600">{rupees(totals.income)}</span>
              {" · "}
              Expenses <span className="font-medium text-red-600">{rupees(totals.expense)}</span>
            </span>
          </div>
        )}

        {error && (
          <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300" role="alert">
            {error}
          </p>
        )}

        {loading && rows.length === 0 ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : rows.length === 0 ? (
          <div className="text-center py-8">
            <p className="text-muted-foreground text-sm">
              {filtered
                ? "No transactions match these filters."
                : "No transactions found. Add your first transaction above."}
            </p>
          </div>
        ) : (
          <div className={`rounded-md border overflow-x-auto transition-opacity ${loading ? "opacity-60" : ""}`}>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="min-w-20">Date</TableHead>
                  <TableHead className="hidden sm:table-cell">Time</TableHead>
                  <TableHead className="min-w-[120px]">Description</TableHead>
                  <TableHead className="hidden md:table-cell">Category</TableHead>
                  <TableHead className="hidden lg:table-cell">Type</TableHead>
                  <TableHead className="text-right min-w-[100px]">Amount</TableHead>
                  <TableHead className="text-right min-w-20">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((transaction) => {
                  const transactionDate = new Date(transaction.date)
                  const formattedDate = transactionDate.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
                  const formattedTime = transactionDate.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })

                  return (
                    <TableRow key={transaction._id}>
                      <TableCell className="font-medium text-sm">{formattedDate}</TableCell>
                      <TableCell className="hidden sm:table-cell text-sm">{formattedTime}</TableCell>
                      <TableCell className="text-sm">
                        <div className="max-w-[150px] truncate">{transaction.description}</div>
                        <div className="md:hidden mt-1">
                          <Badge variant="outline" className="text-xs">{transaction.category}</Badge>
                        </div>
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        <Badge variant="outline" className="text-xs">{transaction.category}</Badge>
                      </TableCell>
                      <TableCell className="hidden lg:table-cell">
                        <Badge variant={transaction.type === "income" ? "default" : "secondary"} className="text-xs">
                          {transaction.type}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <span className={`font-medium text-sm ${transaction.type === "income" ? "text-green-600" : "text-red-600"}`}>
                          {transaction.type === "income" ? "+" : "-"}₹{transaction.amount.toLocaleString()}
                        </span>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setEditingTransaction(transaction)}
                            className="h-8 w-8 p-0"
                            aria-label="Edit transaction"
                          >
                            <Edit className="h-3 w-3 sm:h-4 sm:w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleDelete(transaction._id)}
                            className="h-8 w-8 p-0 text-destructive hover:text-destructive"
                            aria-label="Delete transaction"
                          >
                            <Trash2 className="h-3 w-3 sm:h-4 sm:w-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        )}

        {pagination && pagination.pages > 1 && (
          <div className="flex items-center justify-between gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={loading || pagination.page <= 1}
            >
              <ChevronLeft className="mr-1 h-4 w-4" />
              Newer
            </Button>
            <span className="text-sm text-muted-foreground">
              Page {pagination.page} of {pagination.pages}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage((p) => Math.min(pagination.pages, p + 1))}
              disabled={loading || pagination.page >= pagination.pages}
            >
              Older
              <ChevronRight className="ml-1 h-4 w-4" />
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
