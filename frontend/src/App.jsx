import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import ProtectedRoute from './components/ProtectedRoute';
import DaggyChat from './components/DaggyChat';
import Landing from './pages/Landing';
import Login from './pages/Login';
import Register from './pages/Register';
// The dashboards pull in recharts (~300 kB minified). Loading them lazily keeps
// that out of the landing-page bundle, which is what an anonymous visitor
// downloads first — the page most likely to be seen on a slow mobile link.
const UserDashboard = lazy(() => import('./pages/UserDashboard'));
const TechnicianDashboard = lazy(() => import('./pages/TechnicianDashboard'));
const AdminDashboard = lazy(() => import('./pages/AdminDashboard'));

function RouteFallback() {
  return <div className="container" style={{ padding: '80px 20px' }}><p className="muted">Loading…</p></div>;
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/app" element={<ProtectedRoute roles={['user', 'admin']}><UserDashboard /></ProtectedRoute>} />
          <Route path="/tech" element={<ProtectedRoute roles={['technician', 'admin']}><TechnicianDashboard /></ProtectedRoute>} />
          <Route path="/admin" element={<ProtectedRoute roles={['admin']}><AdminDashboard /></ProtectedRoute>} />
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
        </Suspense>
        <DaggyChat />
      </BrowserRouter>
    </AuthProvider>
  );
}
