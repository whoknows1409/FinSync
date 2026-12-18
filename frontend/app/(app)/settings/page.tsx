"use client"

import { useEffect, useState } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Separator } from "@/components/ui/separator"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { useAuth } from "@/lib/auth-context"
import { useTheme } from "next-themes"
import { User, Bell, Shield, Palette, Database, Upload } from "lucide-react"
import { toast } from "sonner"
import { profileAPI } from "@/lib/api-service"
import { SecurityCard, DeleteAccountButton } from "@/components/settings/account-security"

export default function SettingsPage() {
  const { user, updateUser } = useAuth()
  const { theme, setTheme } = useTheme()
  const [isDarkMode, setIsDarkMode] = useState(theme === "dark")
  const [exporting, setExporting] = useState(false)
  const [notifications, setNotifications] = useState({
    budgetAlerts: true,
    stockAlerts: true,
  })

  const [isGoogleAccount, setIsGoogleAccount] = useState(false)

  // Notification preferences are stored on the account, so they apply on every device
  useEffect(() => {
    let cancelled = false
    profileAPI.getProfile()
      .then((response: any) => {
        if (!cancelled) setIsGoogleAccount(response?.data?.authProvider === 'google')
        const saved = response?.data?.notificationPreferences
        if (!cancelled && saved) {
          setNotifications({
            budgetAlerts: saved.budgetAlerts !== false,
            stockAlerts: saved.stockAlerts !== false,
          })
        }
      })
      .catch(() => {
        // Keep the defaults if the profile cannot be loaded
      })
    return () => {
      cancelled = true
    }
  }, [])

  const handleNotificationToggle = async (key: "budgetAlerts" | "stockAlerts", checked: boolean) => {
    const previous = notifications
    const next = { ...notifications, [key]: checked }
    setNotifications(next)
    try {
      await profileAPI.updateProfile({ notificationPreferences: next })
      toast.success("Notification preferences saved")
    } catch {
      setNotifications(previous)
      toast.error("Could not save your notification preferences")
    }
  }

  const handleThemeToggle = (checked: boolean) => {
    setIsDarkMode(checked)
    setTheme(checked ? "dark" : "light")
  }

  const handleProfileImageUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (file) {
      const reader = new FileReader()
      reader.onload = (e) => {
        const imageUrl = e.target?.result as string
        updateUser({ ...user, profileImage: imageUrl })
        toast.success("Profile image updated")
      }
      reader.readAsDataURL(file)
    }
  }

  const handleExportData = async () => {
    try {
      setExporting(true)
      const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null
      const res = await fetch('/api/export/all', {
        method: 'GET',
        headers: {
          'Cache-Control': 'no-cache',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      })
      if (!res.ok) {
        const err = await res.text().catch(() => '')
        throw new Error(err || `Export failed with status ${res.status}`)
      }
      const blob = await res.blob()
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `finsync-complete-data-${new Date().toISOString().slice(0,10)}.json`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.URL.revokeObjectURL(url)
      toast.success('All data exported successfully')
    } catch (e: any) {
      toast.error(e?.message || 'Failed to export data')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="container mx-auto py-4 sm:py-6 px-4 sm:px-6 space-y-4 sm:space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold">Settings</h1>
          <p className="text-muted-foreground text-sm sm:text-base">Manage your account and application preferences</p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:gap-6">
        {/* Profile Settings */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center space-x-2">
              <User className="h-5 w-5" />
              <span>Profile</span>
            </CardTitle>
            <CardDescription>Update your personal information</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-4">
              <Avatar className="h-20 w-20">
                <AvatarImage src={user?.profileImage} />
                <AvatarFallback className="text-lg">
                  {user?.name?.charAt(0).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <div>
                <Label htmlFor="profile-image" className="cursor-pointer">
                  <Button variant="outline" size="sm" asChild>
                    <span>
                      <Upload className="h-4 w-4 mr-2" />
                      Change Photo
                    </span>
                  </Button>
                </Label>
                <Input
                  id="profile-image"
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={handleProfileImageUpload}
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <Label htmlFor="name">Name</Label>
                <Input id="name" defaultValue={user?.name} />
              </div>
              <div>
                <Label htmlFor="email">Email</Label>
                <Input id="email" defaultValue={user?.email} disabled />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Appearance Settings */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center space-x-2">
              <Palette className="h-5 w-5" />
              <span>Appearance</span>
            </CardTitle>
            <CardDescription>Customize the look and feel of the application</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <Label>Dark Mode</Label>
                <p className="text-sm text-muted-foreground">Switch between light and dark themes</p>
              </div>
              <Switch checked={isDarkMode} onCheckedChange={handleThemeToggle} />
            </div>
          </CardContent>
        </Card>

        {/* Notifications Settings */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center space-x-2">
              <Bell className="h-5 w-5" />
              <span>Notifications</span>
            </CardTitle>
            <CardDescription>Manage your notification preferences</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <Label>Budget Alerts</Label>
                  <p className="text-sm text-muted-foreground">Get notified when a budget is nearly used up or exceeded</p>
                </div>
                <Switch
                  checked={notifications.budgetAlerts}
                  onCheckedChange={(checked) => handleNotificationToggle("budgetAlerts", checked)}
                />
              </div>
              <Separator />
              <div className="flex items-center justify-between">
                <div>
                  <Label>Trading Alerts</Label>
                  <p className="text-sm text-muted-foreground">Get notified when an order fills or is cancelled, and when a watchlist stock reaches your alert price</p>
                </div>
                <Switch
                  checked={notifications.stockAlerts}
                  onCheckedChange={(checked) => handleNotificationToggle("stockAlerts", checked)}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Security */}
        <SecurityCard isGoogleAccount={isGoogleAccount} />

        {/* Data Management */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center space-x-2">
              <Database className="h-5 w-5" />
              <span>Data Management</span>
            </CardTitle>
            <CardDescription>Manage your data and privacy</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <Label>Export All Data</Label>
                <p className="text-sm text-muted-foreground">Download complete backup (transactions, budgets, goals, chat history, etc.)</p>
              </div>
              <Button variant="outline" onClick={handleExportData} disabled={exporting}>{exporting ? 'Exporting...' : 'Export'}</Button>
            </div>
            <Separator />
            <div className="flex items-center justify-between">
              <div>
                <Label>Delete Account</Label>
                <p className="text-sm text-muted-foreground">Permanently delete your account and data</p>
              </div>
              <DeleteAccountButton isGoogleAccount={isGoogleAccount} />
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
