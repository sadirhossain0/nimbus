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
