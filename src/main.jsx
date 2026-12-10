import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import CryptoAgent from "../crypto-agent.jsx";
import BotDashboard from "./BotDashboard.jsx";

// Hash routing: "#/bot" shows the bot dashboard, anything else the market view.
// Hash URLs need no server changes, so they also work behind the Express static fallback.
function App() {
  const [route, setRoute] = useState(window.location.hash);
  useEffect(() => {
    const onChange = () => setRoute(window.location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route.startsWith("#/bot") ? <BotDashboard /> : <CryptoAgent />;
}

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
