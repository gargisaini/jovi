import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { TripProvider } from "./state";
import "./styles/index.css";
import { seedDemoTrips } from "./data/demoSeed";

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("Root element #root not found");

// Seed before the provider reads the database; render regardless of outcome.
void seedDemoTrips().catch(() => {}).finally(() =>
  createRoot(rootEl).render(
    <StrictMode>
      <TripProvider>
        <App />
      </TripProvider>
    </StrictMode>,
  ),
);
