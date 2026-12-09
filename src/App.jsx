import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { CallProvider } from "./context/CallContext";
import { ChatProvider } from "./context/ChatContext";
import { LiveProvider } from "./context/LiveContext";
import { DialogProvider } from "./context/DialogContext";
import { PhotoViewerProvider } from "./context/PhotoViewerContext";
import { SocketProvider } from "./context/SocketContext";
import { StickerProvider } from "./context/StickerContext";
import { ThemeProvider } from "./context/ThemeContext";
import { ToastProvider } from "./context/ToastContext";
import ChatApp from "./pages/ChatApp";
import Login from "./pages/Login";
import Signup from "./pages/Signup";
import ForgotPassword from "./pages/ForgotPassword";

function RequireAuth({ children }) {
  const { user } = useAuth();
  const location = useLocation();

  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return children;
}

function GuestOnly({ children }) {
  const { user } = useAuth();
  if (user) return <Navigate to="/" replace />;
  return children;
}

export default function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <DialogProvider>
          <PhotoViewerProvider>
            <AuthProvider>
              <BrowserRouter>
                <Routes>
                  <Route
                    path="/login"
                    element={
                      <GuestOnly>
                        <Login />
                      </GuestOnly>
                    }
                  />
                  <Route
                    path="/signup"
                    element={
                      <GuestOnly>
                        <Signup />
                      </GuestOnly>
                    }
                  />
                  <Route
                    path="/forgot-password"
                    element={
                      <GuestOnly>
                        <ForgotPassword />
                      </GuestOnly>
                    }
                  />
                  <Route
                    path="/"
                    element={
                      <RequireAuth>
                        <SocketProvider>
                          <StickerProvider>
                            <ChatProvider>
                              <CallProvider>
                                <LiveProvider>
                                  <ChatApp />
                                </LiveProvider>
                              </CallProvider>
                            </ChatProvider>
                          </StickerProvider>
                        </SocketProvider>
                      </RequireAuth>
                    }
                  />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </BrowserRouter>
            </AuthProvider>
          </PhotoViewerProvider>
        </DialogProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
