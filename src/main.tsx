import { createRoot } from "react-dom/client";
import "@fontsource/mukta/400.css";
import "@fontsource/mukta/500.css";
import "@fontsource/mukta/600.css";
import "@fontsource/mukta/700.css";
import "@fontsource/mukta/800.css";
import "./styles.css";
import App from "./App";

// No StrictMode: its double-mounted effects would start the voice conversation twice in development.
createRoot(document.getElementById("root")!).render(<App />);
