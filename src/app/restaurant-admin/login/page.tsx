"use client"

import { useState, useEffect } from "react"
import {
  Utensils,
  ArrowRight,
  Lock,
  Mail,
  CheckCircle2,
  AlertCircle,
  UserPlus,
  LogIn,
  Eye,
  EyeOff,
} from "lucide-react"
import { supabase, isSupabaseConfigured } from "@/lib/supabase"

export default function RestaurantAdminLogin() {
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [restaurantName, setRestaurantName] = useState("")
  const [selectedPlan, setSelectedPlan] = useState<"Starter" | "Pro" | "Enterprise">("Starter")
  const [mode, setMode] = useState<"signin" | "signup">("signin")
  const roleSelection = "restaurant-admin"
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [showPassword, setShowPassword] = useState(false)

  const isConfigured = isSupabaseConfigured()

  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search)
      if (params.get("suspended") === "1") {
        setError("Your account has been suspended. Please contact the platform admin to restore access.")
      }
    }
  }, [])

  const determineRole = (userEmail: string, metaRole?: string) => {
    if (metaRole) return metaRole
    const lower = userEmail.toLowerCase()
    if (lower.includes("superadmin") || lower.includes("super-admin")) return "super-admin"
    if (lower.includes("kitchen") || lower.includes("chef") || lower.includes("cook")) return "pos-kitchen"
    if (lower.includes("reception") || lower.includes("frontdesk") || lower.includes("host")) return "pos-reception"
    if (lower.includes("orders") || lower.includes("cashier") || lower.includes("waiter")) return "pos-orders"
    if (lower.includes("admin") || lower.includes("owner") || lower.includes("manager")) return "restaurant-admin"
    return "restaurant-admin"
  }

  const navigateByRole = (role: string, posRole?: string | null) => {
    if (role === "super-admin") {
      window.location.href = "/restaurant-admin?role=super-admin&tab=tenants"
    } else if (role === "restaurant-admin") {
      window.location.href = "/restaurant-admin?role=restaurant-admin&tab=dashboard"
    } else if (role === "pos-kitchen" || posRole === "kitchen") {
      window.location.href = "/restaurant-admin?role=pos-kitchen&tab=kds"
    } else if (role === "pos-reception" || posRole === "reception") {
      window.location.href = "/restaurant-admin?role=pos-reception&tab=tables"
    } else if (role === "pos-orders" || posRole === "orders" || role === "pos-staff") {
      window.location.href = "/restaurant-admin?role=pos-orders&tab=pos"
    } else {
      window.location.href = "/restaurant-admin?role=restaurant-admin&tab=dashboard"
    }
  }

  const setCookiesAndRedirect = (
    role: string,
    posRole: string | null | undefined,
    restaurantId = "demo-restaurant-1",
    outletId = "demo-outlet-1"
  ) => {
    try {
      localStorage.removeItem("restro_pos_orders")
      localStorage.removeItem("restro_pos_tables")
    } catch {}
    document.cookie = "pos_role=; path=/; max-age=0"
    document.cookie = `restaurant_id=${restaurantId}; path=/; max-age=86400`
    document.cookie = `outlet_id=${outletId}; path=/; max-age=86400`
    document.cookie = `user_role=${role}; path=/; max-age=86400`
    if (posRole) {
      document.cookie = `pos_role=${posRole}; path=/; max-age=86400`
    }
    navigateByRole(role, posRole)
  }

  const resolveTenantForUser = async (
    userEmail: string,
    userRole: string,
    authMode: "signin" | "signup",
    metaRestaurantId?: string
  ): Promise<{ restaurantId: string; outletId: string; suspended?: boolean; error?: string }> => {
    try {
      const res = await fetch("/api/auth/resolve-tenant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: userEmail,
          role: userRole,
          mode: authMode,
          restaurantName: restaurantName.trim() || undefined,
          plan: authMode === "signup" ? selectedPlan : undefined,
          restaurantId: metaRestaurantId,
        }),
      })
      const data = await res.json().catch(() => null)
      if ((res.status === 403 && data?.suspended) || res.status === 404 || !res.ok) {
        return {
          restaurantId: "",
          outletId: "",
          suspended: Boolean(data?.suspended),
          error:
            data?.error ||
            "Account not found or suspended. Please check your credentials or sign up.",
        }
      }
      if (res.ok && data?.restaurantId) {
        return {
          restaurantId: data.restaurantId,
          outletId: data.outletId || `out_${data.restaurantId}`,
        }
      }
    } catch {}
    return { restaurantId: "demo-restaurant-1", outletId: "demo-outlet-1" }
  }

  const handleAuth = async (e?: React.FormEvent) => {
    if (e) e.preventDefault()
    setError(null)
    setSuccess(null)

    if (mode === "signup" && !restaurantName.trim()) {
      setError("Restaurant name is required to create an account.")
      return
    }

    setLoading(true)

    if (isConfigured) {
      try {
        if (mode === "signup") {
          const userRole = "restaurant-admin"
          const resolved = await resolveTenantForUser(email, userRole, "signup")
          const { data, error: signUpErr } = await supabase.auth.signUp({
            email,
            password,
            options: {
              data: {
                role: "restaurant-admin",
                restaurant_id: resolved.restaurantId,
                outlet_id: resolved.outletId,
                restaurant_name: restaurantName.trim() || undefined,
              },
            },
          })

          if (data?.session) {
            setSuccess("Account created successfully!")
            setCookiesAndRedirect(userRole, null, resolved.restaurantId, resolved.outletId)
            return
          } else if (!signUpErr) {
            setSuccess("Account successfully created! Please check your email to confirm and continue.")
            setLoading(false)
            return
          } else {
            setError(signUpErr.message || "Failed to create account")
            setLoading(false)
            return
          }
        } else {
          const { data, error: signInErr } = await supabase.auth.signInWithPassword({
            email,
            password,
          })

          if (!signInErr && data.user) {
            const metaRole =
              (data.user.user_metadata?.role as string) ||
              (data.user.app_metadata?.role as string)
            const metaRestaurantId = data.user.user_metadata?.restaurant_id as string | undefined
            const userRole = determineRole(email, metaRole)
            const posRole = userRole.startsWith("pos-") ? userRole.replace("pos-", "") : null
            const resolved = await resolveTenantForUser(email, userRole, "signin", metaRestaurantId)
            if (resolved.suspended || resolved.error || !resolved.restaurantId) {
              try {
                await supabase.auth.signOut()
              } catch {}
              setError(
                resolved.error ||
                  "Account not found. Please sign up first or contact your administrator."
              )
              setLoading(false)
              return
            }
            setCookiesAndRedirect(userRole, posRole, resolved.restaurantId, resolved.outletId)
            return
          } else if (signInErr) {
            const isBuiltInDemo = [
              "admin@nodedrbistro.in",
              "hello@nodedrbistro.in",
              "orders@nodedrbistro.in",
              "kitchen@nodedrbistro.in",
              "reception@nodedrbistro.in",
              "superadmin@restropos.in",
              "superadmin@platform.com",
            ].includes(email.trim().toLowerCase())
            if (!isBuiltInDemo) {
              setError(signInErr.message || "Invalid email or password.")
              setLoading(false)
              return
            }
          }
        }
      } catch (err: unknown) {
        // Fallback to local
      }
    }

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, role: roleSelection }),
      })

      if (response.ok) {
        const data = await response.json()
        const resolved = await resolveTenantForUser(email, data.role, "signin", data.restaurantId)
        if (resolved.suspended || resolved.error || !resolved.restaurantId) {
          setError(
            resolved.error ||
              "Your account has been suspended. Please contact the platform admin to restore access."
          )
          setLoading(false)
          return
        }
        setCookiesAndRedirect(data.role, data.posRole, resolved.restaurantId, resolved.outletId)
      } else {
        const errData = await response.json().catch(() => null)
        setError(errData?.error || "Invalid email or password")
        setLoading(false)
      }
    } catch {
      setError("Login failed. Please check your connection.")
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen bg-[#F7F5F0] text-[#20252B] flex flex-col font-sans select-none antialiased">
      {/* Top Brand Banner */}
      <div className="bg-[#E9E3D8] border-b border-[#E5E1D9] text-[#20252B] px-4 py-2.5 text-xs font-medium flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Utensils className="w-4 h-4 text-[#C46B4E]" />
          <span className="font-bold tracking-tight">Restro POS Enterprise</span>
        </div>
        <div className="flex items-center gap-2 text-[11px] text-[#64748B]">
          <span className="w-2 h-2 rounded-full bg-[#C46B4E]" />
          <span>System Operational</span>
        </div>
      </div>

      <div className="flex-1 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-2xl border border-[#E5E1D9] p-8 space-y-6 shadow-xs">
          {/* Header */}
          <div className="text-center space-y-2">
            <div className="inline-flex w-12 h-12 rounded-xl bg-[#E9E3D8] text-[#C46B4E] items-center justify-center border border-[#E5E1D9] mb-1">
              <Utensils className="w-6 h-6" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-[#20252B]">Sign In to Restro POS</h1>
            <p className="text-xs text-[#64748B]">
              Enter your credentials to access your restaurant operations
            </p>
          </div>

          {/* Mode Switcher: Sign In vs Register */}
          <div className="grid grid-cols-2 p-1 rounded-xl bg-[#E9E3D8] border border-[#E5E1D9]">
            <button
              type="button"
              onClick={() => {
                setMode("signin")
                setError(null)
                setSuccess(null)
              }}
              className={`py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                mode === "signin"
                  ? "bg-white text-[#20252B] shadow-2xs"
                  : "text-[#64748B] hover:text-[#20252B]"
              }`}
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Sign In</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("signup")
                setError(null)
                setSuccess(null)
              }}
              className={`py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                mode === "signup"
                  ? "bg-white text-[#20252B] shadow-2xs"
                  : "text-[#64748B] hover:text-[#20252B]"
              }`}
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Register</span>
            </button>
          </div>

          {error && (
            <div className="bg-red-50 border border-red-200 text-red-700 text-xs p-3 rounded-xl flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {success && (
            <div className="bg-blue-50 border border-blue-200 text-blue-900 text-xs p-3 rounded-xl flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-blue-700" />
              <span>{success}</span>
            </div>
          )}

          <form onSubmit={handleAuth} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[#20252B]">Email Address</label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="e.g. name@restaurant.com"
                  required
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white border border-[#E5E1D9] text-[#20252B] placeholder-[#64748B] text-xs focus:outline-none focus:border-[#C46B4E] transition"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[#20252B]">Password</label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  required
                  className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-white border border-[#E5E1D9] text-[#20252B] placeholder-[#64748B] text-xs focus:outline-none focus:border-[#C46B4E] transition"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#20252B] transition p-0.5 cursor-pointer"
                  title={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>

            {mode === "signup" && (
              <>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-[#20252B]">
                    Restaurant Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={restaurantName}
                    onChange={(e) => setRestaurantName(e.target.value)}
                    placeholder="e.g. Spice Garden Bistro"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-[#E5E1D9] text-[#20252B] text-xs placeholder-[#64748B]/70 focus:outline-none focus:border-[#C46B4E] transition"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-[#20252B]">
                    Choose Plan <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={selectedPlan}
                    onChange={(e) =>
                      setSelectedPlan(e.target.value as "Starter" | "Pro" | "Enterprise")
                    }
                    className="w-full px-3 py-2.5 rounded-xl bg-white border border-[#E5E1D9] text-[#20252B] text-xs focus:outline-none focus:border-[#C46B4E] transition cursor-pointer"
                  >
                    <option value="Starter">Starter — 1 Outlet (POS, QR Menu, Single KDS)</option>
                    <option value="Pro">Pro — Up to 3 Outlets (Split KDS, Inventory, Reports)</option>
                    <option value="Enterprise">Enterprise — Unlimited Outlets (Multi-Branch & SLA)</option>
                  </select>
                </div>
              </>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 rounded-xl bg-[#C46B4E] hover:bg-[#B25C40] text-white font-semibold text-xs flex items-center justify-center gap-2 transition shadow-xs cursor-pointer disabled:opacity-50"
            >
              <span>
                {loading
                  ? mode === "signup"
                    ? "Creating Account..."
                    : "Signing in..."
                  : mode === "signup"
                  ? "Create Account"
                  : "Sign In"}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        </div>
      </div>
    </div>
  )
}
