import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";

import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/layout.css";
import "./styles/sidebar.css";
import "./styles/chat.css";
import "./styles/modal.css";
import "./styles/thread.css";
import "./styles/auth.css";
import "./styles/toast.css";
import { Capacitor } from "@capacitor/core";

// In the Android app the interface stays fixed like a native app; the website keeps pinch-zoom for accessibility.
if (Capacitor.isNativePlatform()) {
  document
    .querySelector('meta[name="viewport"]')
    ?.setAttribute("content", "width=device-width, initial-scale=1.0, viewport-fit=cover, maximum-scale=1, user-scalable=no");
}

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
