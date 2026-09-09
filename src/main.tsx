import { Component, type ErrorInfo, type ReactNode } from "react";
import ReactDOM from "react-dom/client";
import { applyThemeToDocument, readStoredTheme } from "./theme";
import App from "./App";
import "./styles.css";

class BootErrorBoundary extends Component<{ children: ReactNode }, { message: string | null }> {
  state = { message: null as string | null };

  static getDerivedStateFromError(error: unknown) {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(error, info);
  }

  render() {
    if (this.state.message) {
      return (
        <pre style={{ padding: 48, whiteSpace: "pre-wrap", fontFamily: "sans-serif" }}>
          {this.state.message}
        </pre>
      );
    }
    return this.props.children;
  }
}

window.__mdAppStarted = true;

if (navigator.userAgent.includes("Mac")) {
  document.body.classList.add("is-mac");
}

applyThemeToDocument(readStoredTheme());

ReactDOM.createRoot(document.getElementById("root")!).render(
  <BootErrorBoundary>
    <App />
  </BootErrorBoundary>,
);
