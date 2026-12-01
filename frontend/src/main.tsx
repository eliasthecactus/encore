import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AdminApp } from "./admin/AdminApp";
import "./i18n";
import { registerServiceWorker } from "./offline";
import { Root } from "./Root";
import "./styles.css";

registerServiceWorker();

const path = location.pathname.replace(/\/+$/, "");

createRoot(document.getElementById("root")!).render(
  <StrictMode>{path === "/admin" ? <AdminApp /> : <Root />}</StrictMode>,
);
