import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { installProblemHooks } from "./core/problems";

installProblemHooks();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// For the native apps that will take this one's place. Not needed to show anything, so it comes later.
setTimeout(() => void import("./core/carryOver").then((m) => m.installCarryOver()).catch(() => {}), 5000);
