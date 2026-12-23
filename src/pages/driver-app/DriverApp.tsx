import { Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { DriverTrackingProvider } from '@/contexts/DriverTrackingContext';
import { DriverMobileLayout } from '@/components/driver-app/DriverMobileLayout';
import { LoadingScreen } from '@/components/LoadingScreen';
import NotFound from '@/pages/NotFound';
import DriverDashboard from './DriverDashboard';
import DriverLoads from './DriverLoads';
import DriverLoadDetail from './DriverLoadDetail';
import DriverPayments from './DriverPayments';
import DriverProfile from './DriverProfile';
import DriverTracking from './DriverTracking';
import InvestorLoads from './InvestorLoads';

// Toda la app del driver va en UN solo bloque, a propósito: se carga completa al abrir,
// para que cambiar de pantalla en la carretera no dependa de la señal.

const DriverWrapper = () => {
  const { user, loading, role } = useAuth();

  if (loading) {
    return <LoadingScreen />;
  }

  if (!user) return <Navigate to="/auth" replace />;

  // Non-drivers/investors should not access the driver app
  if (role && role !== 'driver' && role !== 'investor') {
    return <Navigate to="/dashboard" replace />;
  }

  return (
    <DriverTrackingProvider>
      <DriverMobileLayout>
        <Outlet />
      </DriverMobileLayout>
    </DriverTrackingProvider>
  );
};

// Router de loads — driver ve sus cargas, investor ve cargas de solo lectura
const InvestorLoadsRouter = () => {
  const { role } = useAuth();
  return role === 'investor' ? <InvestorLoads /> : <DriverLoads />;
};

const DriverApp = () => (
  <Routes>
    <Route element={<DriverWrapper />}>
      <Route index element={<DriverDashboard />} />
      <Route path="loads" element={<InvestorLoadsRouter />} />
      <Route path="loads/:loadId" element={<DriverLoadDetail />} />
      <Route path="payments" element={<DriverPayments />} />
      <Route path="profile" element={<DriverProfile />} />
      <Route path="tracking" element={<DriverTracking />} />
    </Route>
    <Route path="*" element={<NotFound />} />
  </Routes>
);

export default DriverApp;
