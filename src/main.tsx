import { availableMonitors, getCurrentWindow } from "@tauri-apps/api/window";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./app/App";

import "@unocss/reset/eric-meyer.css";
import "@unocss/reset/sanitize/sanitize.css";
import "virtual:uno.css";

const setupWindow = async () => {
  const monitors = await availableMonitors();

  const targetMonitor = monitors.find((monitor) => monitor.size.width === 2560 && monitor.size.height === 720);

  if (!targetMonitor) {
    throw new Error("Monitor with resolution 2560x720 is not available.");
  }

  await getCurrentWindow().setFullscreenOnMonitor(targetMonitor.position);
};

setupWindow();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
