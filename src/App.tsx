import { Suspense, useState, useEffect } from "react";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { LoadingScreen } from "@/components/LoadingScreen";
import { lazyPage } from "@/lib/lazyPage";
import { supabase } from "@/integrations/supabase/client";
import Auth from "./pages/Auth";
import NotFound from "./pages/NotFound";

import { isNativePlatform } from "./lib/nativeTracking";
import { UpdatePrompt } from "./components/UpdatePrompt";

// Cada página se descarga solo al abrirla (lazyPage). Auth y NotFound van en el inicio.
const AppLayout = lazyPage(() => import("@/components/AppLayout").then(m => ({ default: m.AppLayout })));
const DriverApp = lazyPage(() => import("./pages/driver-app/DriverApp"));
const Dashboard = lazyPage(() => import("./pages/Dashboard"));
const Loads = lazyPage(() => import("./pages/Loads"));
const Fleet = lazyPage(() => import("./pages/Fleet"));
const Drivers = lazyPage(() => import("./pages/Drivers"));
const Investors = lazyPage(() => import("./pages/Investors"));
const Dispatchers = lazyPage(() => import("./pages/Dispatchers"));
const Payments = lazyPage(() => import("./pages/Payments"));
const Invoices = lazyPage(() => import("./pages/Invoices"));
const Companies = lazyPage(() => import("./pages/Companies"));
const Tracking = lazyPage(() => import("./pages/Tracking"));
const DriverRouteHistory = lazyPage(() => import("./pages/DriverRouteHistory"));
const UsersPage = lazyPage(() => import("./pages/UsersPage"));
const Expenses = lazyPage(() => import("./pages/Expenses"));
const Performance = lazyPage(() => import("./pages/Performance"));
const Maintenance = lazyPage(() => import("./pages/Maintenance"));
const WhatsAppPage = lazyPage(() => import("./pages/WhatsApp"));
const CRM = lazyPage(() => import("./pages/CRM"));
const DriverOnboarding = lazyPage(() => import("./pages/DriverOnboarding"));
const Booking = lazyPage(() => import("./pages/Booking"));
const PublicTracking = lazyPage(() => import("./pages/PublicTracking"));
const Install = lazyPage(() => import("./pages/Install"));
const Landing = lazyPage(() => import("./pages/Landing"));
const PrivacyPolicy = lazyPage(() => import("./pages/PrivacyPolicy"));
const ExtensionPrivacy = lazyPage(() => import("./pages/ExtensionPrivacy"));
const DeleteData = lazyPage(() => import("./pages/DeleteData"));
const Documents = lazyPage(() => import("./pages/Documents"));
const SigningUpload = lazyPage(() => import("./pages/signing/Upload"));
const SigningSign = lazyPage(() => import("./pages/signing/Sign"));
const SigningSignTemplate = lazyPage(() => import("./pages/signing/SignTemplate"));
const SigningComplete = lazyPage(() => import("./pages/signing/Complete"));

// La página con la que se abre la app se pide de una vez, sin esperar el login ni el menú
const STAFF_PAGES: Record<string, { preload: () => void }> = {
  "/dashboard": Dashboard,
  "/loads": Loads,
  "/fleet": Fleet,
  "/drivers": Drivers,
  "/investors": Investors,
  "/dispatchers": Dispatchers,
  "/payments": Payments,
  "/invoices": Invoices,
  "/companies": Companies,
  "/tracking": Tracking,
  "/expenses": Expenses,
  "/performance": Performance,
  "/maintenance": Maintenance,
  "/whatsapp": WhatsAppPage,
  "/crm": CRM,
  "/users": UsersPage,
  "/documents": Documents,
  "/driver-route-history": DriverRouteHistory,
};
const openedAt = window.location.pathname;
if (openedAt.startsWith("/driver/") || openedAt === "/driver" || isNativePlatform()) {
  DriverApp.preload();
} else if (STAFF_PAGES[openedAt]) {
  AppLayout.preload();
  STAFF_PAGES[openedAt].preload();
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      staleTime: 1000 * 60 * 5,
    },
  },
});

const withTimeout = <T,>(promise: PromiseLike<T>, fallback: T, label: string, timeoutMs = 8000) =>
  Promise.race<T>([
    Promise.resolve(promise).catch((error) => {
      console.warn(`[App] ${label} failed:`, error);
      return fallback;
    }),
    new Promise<T>((resolve) => {
      window.setTimeout(() => {
        console.warn(`[App] ${label} timed out`);
        resolve(fallback);
      }, timeoutMs);
    }),
  ]);

const ProtectedRoute = ({ children }: { children: React.ReactNode }) => {
  const { user, loading, profile, role } = useAuth();
  const [companyCheck, setCompanyCheck] = useState<{ loaded: boolean; hasCompany: boolean }>({ loaded: false, hasCompany: true });
  const currentPath = window.location.pathname;

  useEffect(() => {
    let cancelled = false;

    const check = async () => {
      if (!profile?.tenant_id || profile.is_master_admin) {
        if (!cancelled) setCompanyCheck({ loaded: true, hasCompany: true });
        return;
      }

      if (!cancelled) setCompanyCheck({ loaded: false, hasCompany: true });

      const result = await withTimeout(
        supabase
          .from("companies")
          .select("id", { count: "exact", head: true })
          .eq("tenant_id", profile.tenant_id),
        { count: 1, error: new Error("company_check_timeout") } as { count: number | null; error: Error | null },
        "company check"
      );

      if (cancelled) return;

      if (result.error) {
        console.warn("[App] Company check fallback used:", result.error);
      }

      setCompanyCheck({ loaded: true, hasCompany: (result.count ?? 1) > 0 });
    };

    void check();

    return () => {
      cancelled = true;
    };
  }, [profile?.tenant_id, profile?.is_master_admin]);

  if (loading || !companyCheck.loaded) {
    return <LoadingScreen />;
  }

  if (!user || !profile) return <Navigate to="/auth" replace />;

  // Solo el personal entra al TMS; drivers, investors (o un rol desconocido) van a la app del driver
  const STAFF_ROLES = ['admin', 'accounting', 'dispatcher', 'master_admin'];
  if (!profile.is_master_admin && (!role || !STAFF_ROLES.includes(role))) return <Navigate to="/driver" replace />;

  // If tenant has no company and user is not on /companies, redirect to setup
  if (!companyCheck.hasCompany && !profile.is_master_admin && currentPath !== '/companies') {
    return <Navigate to="/companies" replace />;
  }

  return <AppLayout>{children}</AppLayout>;
};

const AppRoutes = () => {
  const { user, loading, role } = useAuth();

  if (loading) {
    return <LoadingScreen />;
  }

  const getRedirectPath = () => {
    if (role === 'driver') return '/driver';
    if (role === 'investor') return '/driver/payments';
    return '/dashboard';
  };

  return (
    <Routes>
      <Route path="/auth" element={user ? <Navigate to={getRedirectPath()} replace /> : <Auth />} />
      <Route path="/onboarding/:token" element={<DriverOnboarding />} />
      <Route path="/track/:token" element={<PublicTracking />} />
      <Route path="/agendar" element={<Booking />} />
      <Route path="/agendar/:token" element={<Booking />} />
      <Route path="/install" element={<Install />} />
      <Route path="/" element={user ? <Navigate to={getRedirectPath()} replace /> : isNativePlatform() ? <Navigate to="/auth" replace /> : <Landing />} />
      <Route path="/privacy-policy" element={<PrivacyPolicy />} />
      <Route path="/extension-privacy" element={<ExtensionPrivacy />} />
      <Route path="/delete-data" element={<DeleteData />} />

      {/* Driver mobile routes */}
      <Route path="/driver/*" element={<DriverApp />} />

      {/* App routes */}
      <Route path="/dashboard" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
      <Route path="/loads" element={<ProtectedRoute><Loads /></ProtectedRoute>} />
      <Route path="/fleet" element={<ProtectedRoute><Fleet /></ProtectedRoute>} />
      <Route path="/drivers" element={<ProtectedRoute><Drivers /></ProtectedRoute>} />
      <Route path="/investors" element={<ProtectedRoute><Investors /></ProtectedRoute>} />
      <Route path="/dispatchers" element={<ProtectedRoute><Dispatchers /></ProtectedRoute>} />
      <Route path="/payments" element={<ProtectedRoute><Payments /></ProtectedRoute>} />
      <Route path="/invoices" element={<ProtectedRoute><Invoices /></ProtectedRoute>} />
      <Route path="/companies" element={<ProtectedRoute><Companies /></ProtectedRoute>} />
      <Route path="/tracking" element={<ProtectedRoute><Tracking /></ProtectedRoute>} />
      <Route path="/driver-route-history" element={<ProtectedRoute><DriverRouteHistory /></ProtectedRoute>} />
      <Route path="/expenses" element={<ProtectedRoute><Expenses /></ProtectedRoute>} />
      <Route path="/performance" element={<ProtectedRoute><Performance /></ProtectedRoute>} />
      <Route path="/maintenance" element={<ProtectedRoute><Maintenance /></ProtectedRoute>} />
      <Route path="/whatsapp" element={<ProtectedRoute><WhatsAppPage /></ProtectedRoute>} />
      <Route path="/crm" element={<ProtectedRoute><CRM /></ProtectedRoute>} />
      <Route path="/users" element={<ProtectedRoute><UsersPage /></ProtectedRoute>} />
      <Route path="/documents" element={<ProtectedRoute><Documents /></ProtectedRoute>} />
      <Route path="/documents/upload" element={<ProtectedRoute><SigningUpload /></ProtectedRoute>} />
      <Route path="/documents/sign/:id" element={<SigningSign />} />
      <Route path="/sign/:id" element={<SigningSign />} />
      <Route path="/sign/template/:id" element={<SigningSignTemplate />} />
      <Route path="/documents/complete/:id" element={<SigningComplete />} />

      <Route path="*" element={<NotFound />} />
    </Routes>
  );
};

const App = () => {
  return (
    <ErrorBoundary>
      <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <UpdatePrompt />
            <Toaster />
            <Sonner />
            <AuthProvider>
              <BrowserRouter>
                <ErrorBoundary>
                  <Suspense fallback={<LoadingScreen />}>
                    <AppRoutes />
                  </Suspense>
                </ErrorBoundary>
              </BrowserRouter>
            </AuthProvider>
          </TooltipProvider>
        </QueryClientProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
};

export default App;
