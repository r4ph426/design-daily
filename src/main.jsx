import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.jsx";
import { DesignCursor } from "./DesignCursor.jsx";
import { redirectRetiredInspiration } from "./editorial-routes.js";
import { GridPrototype } from "./grid-prototype.jsx";
import appStyles from "./styles.css?inline";
import gridStyles from "./grid-prototype.css?inline";
import mobileStyles from "./mobile-grid.css?inline";
import squareStyles from "./square-layouts.css?inline";

function usesGridLayout() {
  redirectRetiredInspiration();
  const path = window.location.hash.replace(/^#\/?/, "").split("?")[0];
  return !path || path === "archive" || path === "toolbox" || path.startsWith("questions/") || !window.location.hash.startsWith("#/");
}

function PublishedSite() {
  const [grid, setGrid] = useState(usesGridLayout);
  useEffect(() => {
    const update = () => {
      if (!window.location.hash || window.location.hash === "#" || window.location.hash.startsWith("#/")) setGrid(usesGridLayout());
    };
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);

  useEffect(() => {
    // Release the retired offline shell without touching saved references or drafts.
    if (!navigator.serviceWorker) return;
    const workerUrl = new URL(`${import.meta.env.BASE_URL}inspiration-sw.js`, location.origin).href;
    navigator.serviceWorker.getRegistrations().then((registrations) => Promise.all(
      registrations.filter((registration) => [registration.active, registration.waiting, registration.installing]
        .some((worker) => worker?.scriptURL === workerUrl)).map((registration) => registration.unregister()),
    )).catch(() => {});
  }, []);

  return <><DesignCursor /><style>{(grid ? gridStyles : appStyles) + squareStyles + mobileStyles}</style>{grid ? <GridPrototype /> : <App />}</>;
}

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <PublishedSite />
  </React.StrictMode>,
);
